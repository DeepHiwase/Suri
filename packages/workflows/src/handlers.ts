import {
  compileLocationSystemPrompt,
  extractPostCallIntelligence,
  getCalendarAdapter,
  recordCallMinutesUsage,
  type VoiceFailoverRouter,
} from "@suri/core";
import {
  alerts,
  and,
  asc,
  callLogs,
  carModels,
  customers,
  dealerNotes,
  dealerships,
  enquiries,
  eq,
  followUps,
  inArray,
  locations,
  lte,
  organizations,
  phoneNumbers,
  promptSyncLogs,
  sql,
  voiceAgentBindings,
  type SuriDatabase,
} from "@suri/db";
import {
  formatDateYYYYMMDD,
  isShowroomOpenAt,
  normalizePhone,
  parseShowroomDateTime,
  type CallType,
  type VoiceProviderName,
} from "@suri/shared";

export interface WorkflowDeps {
  db: SuriDatabase;
  voiceRouter: VoiceFailoverRouter;
}

export async function runPostCallIntelligence(
  deps: WorkflowDeps,
  event: {
    provider: VoiceProviderName;
    providerCallId: string;
    locationId: string;
    customerPhone: string;
    customerName?: string;
    callType: CallType;
    durationSeconds: number;
    rawTranscript: string;
    metadata?: Record<string, unknown>;
  },
) {
  const { db } = deps;

  const existingLog = await db
    .select({ id: callLogs.id })
    .from(callLogs)
    .where(eq(callLogs.providerCallId, event.providerCallId))
    .limit(1);

  if (existingLog[0]) {
    return { duplicate: true, callLogId: existingLog[0].id };
  }

  const [locRow] = await db
    .select({
      location: locations,
      dealership: dealerships,
      organization: organizations,
    })
    .from(locations)
    .innerJoin(dealerships, eq(locations.dealershipId, dealerships.id))
    .innerJoin(organizations, eq(locations.organizationId, organizations.id))
    .where(eq(locations.id, event.locationId))
    .limit(1);

  if (!locRow) {
    throw new Error(`Location ${event.locationId} not found for post-call intelligence`);
  }

  const phoneNorm = normalizePhone(event.customerPhone);
  const normalizedPhone = phoneNorm.e164 ?? event.customerPhone;

  const models = await db
    .select({ name: carModels.name })
    .from(carModels)
    .where(and(eq(carModels.dealershipId, locRow.dealership.id), eq(carModels.isActive, true)));

  const intel = await extractPostCallIntelligence(
    event.rawTranscript,
    models.map((m) => m.name),
  );

  const [existingCustomer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.locationId, locRow.location.id), eq(customers.phone, normalizedPhone)))
    .limit(1);

  const now = new Date();
  let customerId: string;

  if (existingCustomer) {
    customerId = existingCustomer.id;
    const mergedModels = Array.from(
      new Set([...existingCustomer.interestedCarModels, ...intel.interestedCarModels]),
    );
    const updatedSummary = existingCustomer.cumulativeDealSummary
      ? `${existingCustomer.cumulativeDealSummary}\n[${now.toISOString().slice(0, 10)}] ${intel.summary}`
      : `[${now.toISOString().slice(0, 10)}] ${intel.summary}`;

    await db
      .update(customers)
      .set({
        customerName: existingCustomer.customerName ?? event.customerName ?? null,
        interestedCarModels: mergedModels,
        statedBudget: intel.statedBudget ?? existingCustomer.statedBudget,
        leadStage: intel.leadStage,
        purchaseTimeline: intel.purchaseTimeline ?? existingCustomer.purchaseTimeline,
        exchangeInterested: existingCustomer.exchangeInterested || intel.exchangeInterested,
        financeInterested: existingCustomer.financeInterested || intel.financeInterested,
        cumulativeDealSummary: updatedSummary,
        totalCallsCount: sql`${customers.totalCallsCount} + 1`,
        lastContactedAt: now,
        updatedAt: now,
      })
      .where(eq(customers.id, customerId));
  } else {
    const [inserted] = await db
      .insert(customers)
      .values({
        organizationId: locRow.organization.id,
        dealershipId: locRow.dealership.id,
        locationId: locRow.location.id,
        phone: normalizedPhone,
        countryCode: phoneNorm.countryCode ?? "+91",
        customerName: event.customerName ?? null,
        interestedCarModels: intel.interestedCarModels,
        statedBudget: intel.statedBudget,
        leadStage: intel.leadStage,
        purchaseTimeline: intel.purchaseTimeline,
        exchangeInterested: intel.exchangeInterested,
        financeInterested: intel.financeInterested,
        cumulativeDealSummary: `[${now.toISOString().slice(0, 10)}] ${intel.summary}`,
        totalCallsCount: 1,
        lastContactedAt: now,
      })
      .returning();
    customerId = inserted!.id;
  }

  const usage = await recordCallMinutesUsage(db, locRow.organization.id, event.durationSeconds);

  const [callLog] = await db
    .insert(callLogs)
    .values({
      organizationId: locRow.organization.id,
      dealershipId: locRow.dealership.id,
      locationId: locRow.location.id,
      customerId,
      providerCallId: event.providerCallId,
      voiceProvider: event.provider,
      callType: event.callType,
      durationSeconds: event.durationSeconds,
      billedMinutes: usage.billedMinutes,
      rawTranscript: event.rawTranscript,
      callSummary: intel.summary,
      sentiment: intel.sentiment,
      customerInterest: intel.interestedCarModels.join(", "),
      nextAction: intel.nextAction,
      extractedMetadata: event.metadata ?? {},
    })
    .returning();

  if (intel.leadStage === "HOT") {
    await db.insert(alerts).values({
      organizationId: locRow.organization.id,
      locationId: locRow.location.id,
      type: "HOT_LEAD",
      channel: "IN_APP",
      recipient: locRow.organization.billingEmail ?? locRow.location.phone ?? "showroom-manager",
      payload: {
        customerId,
        customerPhone: normalizedPhone,
        interestedCarModels: intel.interestedCarModels,
        statedBudget: intel.statedBudget,
        summary: intel.summary,
      },
    });
  }

  let createdFollowUpId: string | null = null;
  if (intel.needsFollowUp) {
    const scheduledFor = new Date(now.getTime() + 2 * 60 * 60_000);
    const [fu] = await db
      .insert(followUps)
      .values({
        organizationId: locRow.organization.id,
        dealershipId: locRow.dealership.id,
        locationId: locRow.location.id,
        customerId,
        callLogId: callLog!.id,
        scheduledFor,
        reason: "LEAD_FOLLOWUP",
        status: "PENDING",
        metadata: { nextAction: intel.nextAction },
      })
      .returning();
    createdFollowUpId = fu?.id ?? null;
  }

  return {
    duplicate: false,
    callLogId: callLog!.id,
    customerId,
    leadStage: intel.leadStage,
    billedMinutes: usage.billedMinutes,
    createdFollowUpId,
  };
}

function nextShowroomOpenWindow(now: Date, openTime: string, timeZone: string): Date {
  const todayStr = formatDateYYYYMMDD(now, timeZone);
  const todayOpen = parseShowroomDateTime(todayStr, openTime, timeZone);
  if (todayOpen && todayOpen.getTime() > now.getTime()) {
    return todayOpen;
  }
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60_000);
  const tomorrowStr = formatDateYYYYMMDD(tomorrow, timeZone);
  return parseShowroomDateTime(tomorrowStr, openTime, timeZone) ?? tomorrow;
}

export async function processSingleFollowUp(
  deps: WorkflowDeps,
  followUpId: string,
  now = new Date(),
): Promise<{ status: "COMPLETED" | "DEFERRED" | "RETRYING" | "FAILED" | "SKIPPED" }> {
  const { db, voiceRouter } = deps;

  const [fu] = await db.select().from(followUps).where(eq(followUps.id, followUpId)).limit(1);
  if (!fu || fu.status !== "PENDING") {
    return { status: "SKIPPED" };
  }

  const [row] = await db
    .select({
      location: locations,
      customer: customers,
      organization: organizations,
    })
    .from(locations)
    .innerJoin(customers, eq(customers.id, fu.customerId))
    .innerJoin(organizations, eq(organizations.id, fu.organizationId))
    .where(eq(locations.id, fu.locationId))
    .limit(1);

  if (!row) {
    await db
      .update(followUps)
      .set({ status: "FAILED", lastError: "Location or customer not found", updatedAt: now })
      .where(eq(followUps.id, fu.id));
    return { status: "FAILED" };
  }

  const { location, customer, organization } = row;

  if (!isShowroomOpenAt(now, location.openTime, location.closeTime, location.timezone)) {
    const deferredTo = nextShowroomOpenWindow(now, location.openTime, location.timezone);
    await db
      .update(followUps)
      .set({ scheduledFor: deferredTo, updatedAt: now })
      .where(eq(followUps.id, fu.id));
    return { status: "DEFERRED" };
  }

  await db
    .update(followUps)
    .set({ status: "IN_PROGRESS", updatedAt: now })
    .where(eq(followUps.id, fu.id));

  const [binding] = await db
    .select()
    .from(voiceAgentBindings)
    .where(eq(voiceAgentBindings.locationId, location.id))
    .limit(1);

  const [outboundNum] = await db
    .select()
    .from(phoneNumbers)
    .where(and(eq(phoneNumbers.locationId, location.id), eq(phoneNumbers.outboundEnabled, true)))
    .limit(1);

  try {
    await voiceRouter.placeOutboundWithFailover({
      db,
      primaryProvider: (binding?.primaryProvider ?? "sarvam") as VoiceProviderName,
      fallbackProvider: (binding?.fallbackProvider ?? "elevenlabs") as VoiceProviderName,
      primaryAgentId: binding?.primaryAgentId ?? `agent_${location.id.slice(0, 8)}`,
      fallbackAgentId: binding?.fallbackAgentId,
      request: {
        locationId: location.id,
        toPhone: customer.phone,
        fromPhone: outboundNum?.e164Number ?? location.phone ?? undefined,
        customerName: customer.customerName ?? undefined,
        reason: fu.reason,
        contextVariables: {
          customerName: customer.customerName ?? "Customer",
          locationName: location.name,
          reason: fu.reason,
        },
      },
    });

    await db
      .update(followUps)
      .set({
        status: "COMPLETED",
        attemptCount: fu.attemptCount + 1,
        completedAt: now,
        updatedAt: now,
      })
      .where(eq(followUps.id, fu.id));

    return { status: "COMPLETED" };
  } catch (err) {
    const nextAttempt = fu.attemptCount + 1;
    const errorMsg = err instanceof Error ? err.message : "Outbound call dispatch failed";

    if (nextAttempt >= fu.maxAttempts) {
      await db
        .update(followUps)
        .set({
          status: "FAILED",
          attemptCount: nextAttempt,
          lastError: errorMsg,
          updatedAt: now,
        })
        .where(eq(followUps.id, fu.id));

      await db.insert(alerts).values({
        organizationId: organization.id,
        locationId: location.id,
        type: "PROVIDER_FAILOVER",
        channel: "IN_APP",
        recipient: organization.billingEmail ?? "super_admin",
        payload: { followUpId: fu.id, customerPhone: customer.phone, error: errorMsg },
      });

      return { status: "FAILED" };
    }

    const backoffMs = 15 * 60_000 * Math.pow(2, nextAttempt - 1);
    await db
      .update(followUps)
      .set({
        status: "PENDING",
        attemptCount: nextAttempt,
        lastError: errorMsg,
        scheduledFor: new Date(now.getTime() + backoffMs),
        updatedAt: now,
      })
      .where(eq(followUps.id, fu.id));

    return { status: "RETRYING" };
  }
}

export async function runDueFollowUps(deps: WorkflowDeps, now = new Date()) {
  const due = await deps.db
    .select({ id: followUps.id })
    .from(followUps)
    .where(and(eq(followUps.status, "PENDING"), lte(followUps.scheduledFor, now)))
    .orderBy(asc(followUps.scheduledFor))
    .limit(50);

  const results: Array<{ followUpId: string; status: string }> = [];
  for (const item of due) {
    const outcome = await processSingleFollowUp(deps, item.id, now);
    results.push({ followUpId: item.id, status: outcome.status });
  }
  return results;
}

export async function runCalendarSync(
  deps: WorkflowDeps,
  data: {
    operation: "create" | "update" | "delete";
    enquiryId: string;
    locationId: string;
    externalCalendarEventId?: string | null;
  },
) {
  const { db } = deps;
  const [loc] = await db.select().from(locations).where(eq(locations.id, data.locationId)).limit(1);
  if (!loc) return { synced: false, reason: "location_not_found" };

  const adapter = getCalendarAdapter(loc.calendarProvider);
  if (adapter.name === "none" || !loc.calendarId) {
    return { synced: true, skipped: true };
  }

  if (data.operation === "delete" && data.externalCalendarEventId) {
    return adapter.deleteEvent(
      loc.calendarId,
      data.externalCalendarEventId,
      loc.calendarTokensEncrypted,
    );
  }

  const [enq] = await db
    .select({
      enquiry: enquiries,
      customer: customers,
    })
    .from(enquiries)
    .innerJoin(customers, eq(enquiries.customerId, customers.id))
    .where(eq(enquiries.id, data.enquiryId))
    .limit(1);

  if (!enq) return { synced: false, reason: "enquiry_not_found" };

  const eventInput = {
    calendarId: loc.calendarId,
    summary: `Test Drive: ${enq.enquiry.carModel} — ${enq.customer.customerName ?? enq.customer.phone}`,
    description: `Customer: ${enq.customer.customerName ?? "N/A"} (${enq.customer.phone})`,
    startAt: enq.enquiry.startAt,
    endAt: enq.enquiry.endAt,
    timeZone: loc.timezone,
  };

  if (data.operation === "update" && enq.enquiry.externalCalendarEventId) {
    return adapter.updateEvent(
      enq.enquiry.externalCalendarEventId,
      eventInput,
      loc.calendarTokensEncrypted,
    );
  }

  const created = await adapter.createEvent(eventInput, loc.calendarTokensEncrypted);
  if (created.synced && created.externalEventId) {
    await db
      .update(enquiries)
      .set({ externalCalendarEventId: created.externalEventId, updatedAt: new Date() })
      .where(eq(enquiries.id, enq.enquiry.id));
  }
  return created;
}

export async function runBulkCancelFanOut(
  deps: WorkflowDeps,
  data: { locationId: string; enquiryIds: string[]; followUpIds: string[] },
  now = new Date(),
) {
  const { db } = deps;

  if (data.enquiryIds.length > 0) {
    const cancelledRows = await db
      .select({
        id: enquiries.id,
        externalCalendarEventId: enquiries.externalCalendarEventId,
      })
      .from(enquiries)
      .where(inArray(enquiries.id, data.enquiryIds));

    for (const row of cancelledRows) {
      if (row.externalCalendarEventId) {
        await runCalendarSync(deps, {
          operation: "delete",
          enquiryId: row.id,
          locationId: data.locationId,
          externalCalendarEventId: row.externalCalendarEventId,
        });
      }
    }
  }

  const callOutcomes = [];
  for (const fuId of data.followUpIds) {
    const outcome = await processSingleFollowUp(deps, fuId, now);
    callOutcomes.push({ followUpId: fuId, ...outcome });
  }
  return callOutcomes;
}

export async function runPromptSync(deps: WorkflowDeps, locationId: string) {
  const { db, voiceRouter } = deps;
  const compiled = await compileLocationSystemPrompt(db, locationId);

  const [binding] = await db
    .select()
    .from(voiceAgentBindings)
    .where(eq(voiceAgentBindings.locationId, locationId))
    .limit(1);

  const targets: Array<{ provider: VoiceProviderName; agentId: string }> = [
    {
      provider: (binding?.primaryProvider ?? "sarvam") as VoiceProviderName,
      agentId: binding?.primaryAgentId ?? `agent_${locationId.slice(0, 8)}`,
    },
  ];
  if (binding?.fallbackAgentId) {
    targets.push({
      provider: (binding.fallbackProvider ?? "elevenlabs") as VoiceProviderName,
      agentId: binding.fallbackAgentId,
    });
  }

  const logs = [];
  for (const t of targets) {
    const res = await voiceRouter.getAdapter(t.provider).syncAgentConfig({
      agentId: t.agentId,
      systemPrompt: compiled.prompt,
      locationName: compiled.location.name,
    });

    const [log] = await db
      .insert(promptSyncLogs)
      .values({
        locationId,
        provider: t.provider,
        compiledPromptHash: compiled.hash,
        compiledPromptPreview: compiled.prompt.slice(0, 240),
        status: res.synced ? "SYNCED" : "FAILED",
        errorMessage: res.errorMessage,
      })
      .returning();
    logs.push(log!);
  }

  return { hash: compiled.hash, logs };
}

export async function runDealerNoteResummary(deps: WorkflowDeps, customerId: string) {
  const { db } = deps;
  const unmerged = await db
    .select()
    .from(dealerNotes)
    .where(and(eq(dealerNotes.customerId, customerId), eq(dealerNotes.mergedIntoAiSummary, false)))
    .orderBy(asc(dealerNotes.createdAt));

  if (unmerged.length === 0) return { mergedCount: 0 };

  const [cust] = await db.select().from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!cust) return { mergedCount: 0 };

  const noteLines = unmerged.map(
    (n) => `[Dealer Note ${n.createdAt.toISOString().slice(0, 10)}] ${n.note}`,
  );
  const nextSummary = [cust.cumulativeDealSummary, ...noteLines].filter(Boolean).join("\n");

  await db
    .update(customers)
    .set({ cumulativeDealSummary: nextSummary, updatedAt: new Date() })
    .where(eq(customers.id, customerId));

  await db
    .update(dealerNotes)
    .set({ mergedIntoAiSummary: true })
    .where(
      inArray(
        dealerNotes.id,
        unmerged.map((n) => n.id),
      ),
    );

  return { mergedCount: unmerged.length, cumulativeDealSummary: nextSummary };
}
