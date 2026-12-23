import {
  and,
  carModels,
  customers,
  desc,
  enquiries,
  eq,
  gt,
  locationCarOverrides,
  lt,
  ne,
  sql,
  type dealerships,
  type locations,
  type organizations,
  type SuriDatabase,
} from "@suri/db";
import {
  bookAppointmentSchema,
  buildVoiceError,
  buildVoiceSuccess,
  cancelAppointmentSchema,
  checkAvailabilitySchema,
  computeSlotTimes,
  customerLookupSchema,
  findAlternativeSlots,
  formatDateYYYYMMDD,
  formatMissingFieldsError,
  formatShowroomTimeSpoken,
  formatTimeHHmm,
  getCarCatalogSchema,
  isWithinShowroomHours,
  normalizePhone,
  parseShowroomDateTime,
  rescheduleAppointmentSchema,
  VOICE_ERROR_CODES,
  type VoiceToolResponse,
} from "@suri/shared";
import { checkOrganizationQuota } from "./quota-service";

export interface VoiceLocationContext {
  organization: typeof organizations.$inferSelect;
  dealership: typeof dealerships.$inferSelect;
  location: typeof locations.$inferSelect;
}

export interface CalendarSyncDescriptor {
  operation: "create" | "update" | "delete";
  enquiryId: string;
  locationId: string;
  externalCalendarEventId?: string | null;
}

export interface VoiceToolExecutionResult<
  T extends Record<string, unknown> = Record<string, unknown>,
> {
  httpStatus: number;
  body: VoiceToolResponse<T>;
  calendarSyncJobs?: CalendarSyncDescriptor[];
}

async function ensureActiveQuota(
  db: SuriDatabase,
  action: VoiceToolResponse["action"],
  organizationId: string,
): Promise<VoiceToolExecutionResult | null> {
  const quota = await checkOrganizationQuota(db, organizationId);
  if (quota.allowed) return null;

  // Missing subscription is treated as allowed ONLY if organization explicitly has no subscription row yet?
  // No — paid SaaS enforces quota strictly! Return voice-friendly callback message instead of crashing.
  return {
    httpStatus: 200,
    body: buildVoiceError({
      action,
      error_code: VOICE_ERROR_CODES.QUOTA_EXCEEDED,
      message: `Organization call quota unavailable (${quota.reason ?? "quota_exceeded"}).`,
      spoken_message:
        "Our automated booking line has reached its limit for now. Please share your name and number and our showroom team will call you right back.",
      data: { reason: quota.reason ?? "quota_exceeded" },
    }),
  };
}

export async function executeCustomerLookup(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
): Promise<VoiceToolExecutionResult> {
  const parsed = customerLookupSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      httpStatus: 400,
      body: formatMissingFieldsError("customer_lookup", ["phone"]),
    };
  }

  const phoneNorm = normalizePhone(parsed.data.phone);
  if (!phoneNorm.valid || !phoneNorm.e164) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "customer_lookup",
        error_code: VOICE_ERROR_CODES.INVALID_PHONE,
        message: "Invalid phone number format.",
        spoken_message: "Could you please repeat your 10-digit mobile number?",
        flags: { found: false },
      }),
    };
  }

  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.locationId, ctx.location.id), eq(customers.phone, phoneNorm.e164)))
    .limit(1);

  if (!customer) {
    return {
      httpStatus: 200,
      body: buildVoiceSuccess({
        action: "customer_lookup",
        message: "No existing customer record found for this showroom.",
        spoken_message:
          "Welcome to our showroom. May I know your name and which car you are looking at?",
        flags: { found: false },
        data: { phone: phoneNorm.e164 },
      }),
    };
  }

  const recentEnquiries = await db
    .select()
    .from(enquiries)
    .where(and(eq(enquiries.locationId, ctx.location.id), eq(enquiries.customerId, customer.id)))
    .orderBy(desc(enquiries.createdAt))
    .limit(5);

  const upcomingBooked = recentEnquiries.find(
    (e) => e.status === "booked" && e.startAt.getTime() > Date.now(),
  );

  const greetingName = customer.customerName ? ` ${customer.customerName}` : "";
  const spoken = upcomingBooked
    ? `Welcome back${greetingName}. I see your upcoming ${upcomingBooked.carModel} test drive on ${upcomingBooked.requestedDate} at ${upcomingBooked.requestedTime}.`
    : `Welcome back${greetingName}. How can I help you today?`;

  return {
    httpStatus: 200,
    body: buildVoiceSuccess({
      action: "customer_lookup",
      message: "Customer record found.",
      spoken_message: spoken,
      flags: { found: true },
      data: {
        customer_id: customer.id,
        customer_name: customer.customerName,
        phone: customer.phone,
        preferred_language: customer.preferredLanguage,
        lead_stage: customer.leadStage,
        interested_car_models: customer.interestedCarModels,
        stated_budget: customer.statedBudget,
        cumulative_deal_summary: customer.cumulativeDealSummary,
        history_count: recentEnquiries.length,
        upcoming_appointment: upcomingBooked
          ? {
              enquiry_id: upcomingBooked.id,
              car_model: upcomingBooked.carModel,
              requested_date: upcomingBooked.requestedDate,
              requested_time: upcomingBooked.requestedTime,
              calendar_event_id: upcomingBooked.externalCalendarEventId,
            }
          : null,
      },
    }),
  };
}

export async function executeGetCarCatalog(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
): Promise<VoiceToolExecutionResult> {
  const parsed = getCarCatalogSchema.safeParse(rawInput ?? {});
  const filterModel = parsed.success ? parsed.data.car_model?.trim().toLowerCase() : undefined;
  const onlyTestDrive = parsed.success ? parsed.data.only_test_drive : false;

  const models = await db
    .select()
    .from(carModels)
    .where(and(eq(carModels.dealershipId, ctx.dealership.id), eq(carModels.isActive, true)));

  const overrides = await db
    .select()
    .from(locationCarOverrides)
    .where(eq(locationCarOverrides.locationId, ctx.location.id));
  const overrideMap = new Map(overrides.map((o) => [o.carModelId, o]));

  const items = models
    .map((m) => {
      const ov = overrideMap.get(m.id);
      const testDriveAvailable = ov?.testDriveAvailable ?? m.isTestDriveAvailable;
      return {
        id: m.id,
        name: m.name,
        price_range: m.priceRange,
        monthly_offer: ov?.localOffer ?? m.monthlyOffer,
        waiting_period: m.waitingPeriod,
        specs_summary: m.specsSummary,
        in_stock: ov?.inStock ?? true,
        test_drive_available: testDriveAvailable,
        variants: m.variants,
        local_notes: ov?.customNotes ?? null,
      };
    })
    .filter((item) => {
      if (onlyTestDrive && !item.test_drive_available) return false;
      if (filterModel && !item.name.toLowerCase().includes(filterModel)) return false;
      return true;
    });

  const spoken =
    items.length === 0
      ? `I couldn't find matching car details at ${ctx.location.name} right now.`
      : items.length === 1
        ? `${items[0]!.name} is priced at ${items[0]!.price_range}${items[0]!.monthly_offer ? ` with current offer: ${items[0]!.monthly_offer}` : ""}.`
        : `We currently have ${items.map((i) => i.name).join(", ")} available at ${ctx.location.name}. Which model would you like details for?`;

  return {
    httpStatus: 200,
    body: buildVoiceSuccess({
      action: "get_car_catalog",
      message: `Loaded ${items.length} car model(s) for ${ctx.location.name}.`,
      spoken_message: spoken,
      data: {
        dealership: ctx.dealership.name,
        location: ctx.location.name,
        cars: items,
      },
    }),
  };
}

function validateAppointmentFields(
  action: "check_availability" | "book_appointment",
  rawInput: unknown,
  location: typeof locations.$inferSelect,
  now: Date,
) {
  const schema = action === "book_appointment" ? bookAppointmentSchema : checkAvailabilitySchema;
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false as const,
      result: {
        httpStatus: 400,
        body: formatMissingFieldsError(action, [
          "customer_name",
          "phone",
          "car_model",
          "requested_date",
          "requested_time",
        ]),
      },
    };
  }

  const phoneNorm = normalizePhone(parsed.data.phone);
  if (!phoneNorm.valid || !phoneNorm.e164) {
    return {
      ok: false as const,
      result: {
        httpStatus: 400,
        body: buildVoiceError({
          action,
          error_code: VOICE_ERROR_CODES.INVALID_PHONE,
          message: "Invalid phone number.",
          spoken_message: "Please share a valid 10-digit mobile number.",
          flags: { available: false, booked: false },
        }),
      },
    };
  }

  const startAt = parseShowroomDateTime(
    parsed.data.requested_date,
    parsed.data.requested_time,
    location.timezone,
  );
  if (!startAt) {
    return {
      ok: false as const,
      result: {
        httpStatus: 400,
        body: buildVoiceError({
          action,
          error_code: VOICE_ERROR_CODES.INVALID_DATE_TIME,
          message: "Invalid requested_date or requested_time format.",
          spoken_message: "Could you please repeat the preferred date and time?",
          flags: { available: false, booked: false },
        }),
      },
    };
  }

  if (startAt.getTime() <= now.getTime()) {
    return {
      ok: false as const,
      result: {
        httpStatus: 400,
        body: buildVoiceError({
          action,
          error_code: VOICE_ERROR_CODES.PAST_APPOINTMENT,
          message: "Requested appointment time is in the past.",
          spoken_message: "That time has already passed. Please choose an upcoming date and time.",
          flags: { available: false, booked: false },
        }),
      },
    };
  }

  const { endAt, blockedUntil } = computeSlotTimes(
    startAt,
    location.slotDurationMin,
    location.bufferMin,
  );

  if (
    !isWithinShowroomHours(startAt, endAt, location.openTime, location.closeTime, location.timezone)
  ) {
    return {
      ok: false as const,
      result: {
        httpStatus: 400,
        body: buildVoiceError({
          action,
          error_code: VOICE_ERROR_CODES.OUTSIDE_SHOWROOM_HOURS,
          message: `Requested slot is outside showroom hours (${location.openTime}-${location.closeTime} ${location.timezone}).`,
          spoken_message: `Our showroom is open from ${location.openTime} to ${location.closeTime}. Please pick a time within showroom hours.`,
          flags: { available: false, booked: false },
        }),
      },
    };
  }

  return {
    ok: true as const,
    data: {
      customerName: parsed.data.customer_name.trim(),
      phone: phoneNorm.e164,
      countryCode: phoneNorm.countryCode ?? "+91",
      carModel: parsed.data.car_model.trim(),
      requestedDate: parsed.data.requested_date.trim(),
      requestedTime: parsed.data.requested_time.trim(),
      source:
        "source" in parsed.data && typeof parsed.data.source === "string" && parsed.data.source
          ? parsed.data.source
          : "voice_agent",
      startAt,
      endAt,
      blockedUntil,
    },
  };
}

export async function executeCheckAvailability(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
  now = new Date(),
): Promise<VoiceToolExecutionResult> {
  const quotaErr = await ensureActiveQuota(db, "check_availability", ctx.organization.id);
  if (quotaErr) return quotaErr;

  const validated = validateAppointmentFields("check_availability", rawInput, ctx.location, now);
  if (!validated.ok) return validated.result;

  const { startAt, endAt, blockedUntil, requestedDate } = validated.data;

  // Query all active booked slots for the requested day (with buffer margin)
  const dayStart = parseShowroomDateTime(requestedDate, "00:00", ctx.location.timezone)!;
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60_000);

  const dayBookings = await db
    .select({
      id: enquiries.id,
      startAt: enquiries.startAt,
      blockedUntil: enquiries.blockedUntil,
    })
    .from(enquiries)
    .where(
      and(
        eq(enquiries.locationId, ctx.location.id),
        eq(enquiries.status, "booked"),
        lt(enquiries.startAt, dayEnd),
        gt(enquiries.blockedUntil, dayStart),
      ),
    );

  const hasConflict = dayBookings.some(
    (b) =>
      startAt.getTime() < b.blockedUntil.getTime() && b.startAt.getTime() < blockedUntil.getTime(),
  );

  if (!hasConflict) {
    const spokenTime = formatShowroomTimeSpoken(startAt, ctx.location.timezone);
    return {
      httpStatus: 200,
      body: buildVoiceSuccess({
        action: "check_availability",
        message: "Requested appointment slot is available.",
        spoken_message: `Yes, ${spokenTime} on ${requestedDate} is available at ${ctx.location.name}. Should I confirm your booking?`,
        flags: { available: true, booked: false },
        data: {
          appointment_start: startAt.toISOString(),
          appointment_end: endAt.toISOString(),
          blocked_until: blockedUntil.toISOString(),
        },
      }),
    };
  }

  const alternateSlots = findAlternativeSlots({
    requestedDate,
    requestedStart: startAt,
    now,
    openTime: ctx.location.openTime,
    closeTime: ctx.location.closeTime,
    slotDurationMin: ctx.location.slotDurationMin,
    bufferMin: ctx.location.bufferMin,
    timeZone: ctx.location.timezone,
    busySlots: dayBookings,
    limit: 3,
  });

  const spokenAlts =
    alternateSlots.length > 0
      ? `That time is busy, but I have openings at ${alternateSlots.map((s) => s.spokenTime).join(", ")}. Which works for you?`
      : "That slot is unavailable and there are no more openings on that day. Would you like to check another date?";

  return {
    httpStatus: 200,
    body: buildVoiceSuccess({
      action: "check_availability",
      message: "Requested appointment slot is not available.",
      spoken_message: spokenAlts,
      flags: { available: false, booked: false },
      data: {
        alternative_slots: alternateSlots,
      },
    }),
  };
}

export async function executeBookAppointment(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
  now = new Date(),
): Promise<VoiceToolExecutionResult> {
  const quotaErr = await ensureActiveQuota(db, "book_appointment", ctx.organization.id);
  if (quotaErr) return quotaErr;

  const validated = validateAppointmentFields("book_appointment", rawInput, ctx.location, now);
  if (!validated.ok) return validated.result;

  const d = validated.data;

  const txOutcome = await db.transaction(async (tx) => {
    // Serialize concurrent booking attempts per showroom location
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.location.id}))`);

    const conflicts = await tx
      .select({ id: enquiries.id })
      .from(enquiries)
      .where(
        and(
          eq(enquiries.locationId, ctx.location.id),
          eq(enquiries.status, "booked"),
          lt(enquiries.startAt, d.blockedUntil),
          gt(enquiries.blockedUntil, d.startAt),
        ),
      )
      .limit(1);

    if (conflicts.length > 0) {
      return { conflict: true as const };
    }

    const existingCustomers = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.locationId, ctx.location.id), eq(customers.phone, d.phone)))
      .limit(1);

    let customerId: string;
    if (existingCustomers[0]) {
      customerId = existingCustomers[0].id;
      const models = new Set(existingCustomers[0].interestedCarModels);
      models.add(d.carModel);
      await tx
        .update(customers)
        .set({
          customerName: existingCustomers[0].customerName ?? d.customerName,
          interestedCarModels: Array.from(models),
          lastContactedAt: now,
          updatedAt: now,
        })
        .where(eq(customers.id, customerId));
    } else {
      const [insertedCustomer] = await tx
        .insert(customers)
        .values({
          organizationId: ctx.organization.id,
          dealershipId: ctx.dealership.id,
          locationId: ctx.location.id,
          phone: d.phone,
          countryCode: d.countryCode,
          customerName: d.customerName,
          interestedCarModels: [d.carModel],
          leadStage: "HOT",
          lastContactedAt: now,
        })
        .returning();
      customerId = insertedCustomer!.id;
    }

    const [enquiry] = await tx
      .insert(enquiries)
      .values({
        organizationId: ctx.organization.id,
        dealershipId: ctx.dealership.id,
        locationId: ctx.location.id,
        customerId,
        action: "book_appointment",
        carModel: d.carModel,
        requestedDate: d.requestedDate,
        requestedTime: d.requestedTime,
        startAt: d.startAt,
        endAt: d.endAt,
        blockedUntil: d.blockedUntil,
        status: "booked",
        source: d.source,
      })
      .returning();

    return { conflict: false as const, enquiry: enquiry!, customerId };
  });

  if (txOutcome.conflict) {
    return {
      httpStatus: 409,
      body: buildVoiceError({
        action: "book_appointment",
        error_code: VOICE_ERROR_CODES.SLOT_UNAVAILABLE,
        message: "This slot is no longer available.",
        spoken_message:
          "Sorry, that appointment time was just booked by someone else. Please choose another time.",
        flags: { available: false, booked: false },
      }),
    };
  }

  const spokenTime = formatShowroomTimeSpoken(d.startAt, ctx.location.timezone);
  return {
    httpStatus: 201,
    body: buildVoiceSuccess({
      action: "book_appointment",
      message: `Appointment booked for ${d.requestedDate} at ${d.requestedTime}.`,
      spoken_message: `Your test drive for the ${d.carModel} is confirmed at ${ctx.location.name} on ${d.requestedDate} at ${spokenTime}.`,
      flags: { available: false, booked: true },
      data: {
        enquiry_id: txOutcome.enquiry.id,
        customer_id: txOutcome.customerId,
        car_model: d.carModel,
        appointment_start: d.startAt.toISOString(),
        appointment_end: d.endAt.toISOString(),
        blocked_until: d.blockedUntil.toISOString(),
      },
    }),
    calendarSyncJobs: [
      {
        operation: "create",
        enquiryId: txOutcome.enquiry.id,
        locationId: ctx.location.id,
      },
    ],
  };
}

export async function executeCancelAppointment(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
): Promise<VoiceToolExecutionResult> {
  const parsed = cancelAppointmentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      httpStatus: 400,
      body: formatMissingFieldsError("cancel_appointment", ["phone"]),
    };
  }

  const phoneNorm = normalizePhone(parsed.data.phone);
  if (!phoneNorm.valid || !phoneNorm.e164) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "cancel_appointment",
        error_code: VOICE_ERROR_CODES.INVALID_PHONE,
        message: "Invalid phone number.",
        spoken_message: "Please share your valid 10-digit mobile number.",
        flags: { cancelled: false },
      }),
    };
  }

  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.locationId, ctx.location.id), eq(customers.phone, phoneNorm.e164)))
    .limit(1);

  if (!customer) {
    return {
      httpStatus: 404,
      body: buildVoiceError({
        action: "cancel_appointment",
        error_code: VOICE_ERROR_CODES.APPOINTMENT_NOT_FOUND,
        message: "No customer or appointment found for that phone number.",
        spoken_message: "I couldn't find an appointment under that phone number.",
        flags: { cancelled: false, already_cancelled: false },
      }),
    };
  }

  const matchCond = parsed.data.enquiry_id
    ? and(
        eq(enquiries.locationId, ctx.location.id),
        eq(enquiries.customerId, customer.id),
        eq(enquiries.id, parsed.data.enquiry_id),
      )
    : parsed.data.calendar_event_id
      ? and(
          eq(enquiries.locationId, ctx.location.id),
          eq(enquiries.customerId, customer.id),
          eq(enquiries.externalCalendarEventId, parsed.data.calendar_event_id),
        )
      : and(eq(enquiries.locationId, ctx.location.id), eq(enquiries.customerId, customer.id));

  const [target] = await db
    .select()
    .from(enquiries)
    .where(matchCond)
    .orderBy(desc(enquiries.startAt))
    .limit(1);

  if (!target) {
    return {
      httpStatus: 404,
      body: buildVoiceError({
        action: "cancel_appointment",
        error_code: VOICE_ERROR_CODES.APPOINTMENT_NOT_FOUND,
        message: "Appointment not found.",
        spoken_message: "I couldn't find that appointment to cancel.",
        flags: { cancelled: false, already_cancelled: false },
      }),
    };
  }

  if (target.status === "cancelled") {
    return {
      httpStatus: 200,
      body: buildVoiceSuccess({
        action: "cancel_appointment",
        message: "Appointment was already cancelled.",
        spoken_message: "That appointment has already been cancelled.",
        flags: { cancelled: false, already_cancelled: true },
        data: { enquiry_id: target.id },
      }),
    };
  }

  await db
    .update(enquiries)
    .set({
      status: "cancelled",
      cancellationReason: "customer_requested",
      updatedAt: new Date(),
    })
    .where(eq(enquiries.id, target.id));

  return {
    httpStatus: 200,
    body: buildVoiceSuccess({
      action: "cancel_appointment",
      message: "Appointment cancelled successfully.",
      spoken_message: `Your ${target.carModel} appointment on ${target.requestedDate} has been cancelled.`,
      flags: { cancelled: true, already_cancelled: false },
      data: {
        enquiry_id: target.id,
        calendar_event_id: target.externalCalendarEventId,
      },
    }),
    calendarSyncJobs: target.externalCalendarEventId
      ? [
          {
            operation: "delete",
            enquiryId: target.id,
            locationId: ctx.location.id,
            externalCalendarEventId: target.externalCalendarEventId,
          },
        ]
      : [],
  };
}

export async function executeRescheduleAppointment(
  db: SuriDatabase,
  ctx: VoiceLocationContext,
  rawInput: unknown,
  now = new Date(),
): Promise<VoiceToolExecutionResult> {
  const quotaErr = await ensureActiveQuota(db, "reschedule_appointment", ctx.organization.id);
  if (quotaErr) return quotaErr;

  const parsed = rescheduleAppointmentSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      httpStatus: 400,
      body: formatMissingFieldsError("reschedule_appointment", [
        "phone",
        "requested_date",
        "requested_time",
      ]),
    };
  }

  const phoneNorm = normalizePhone(parsed.data.phone);
  if (!phoneNorm.valid || !phoneNorm.e164) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.INVALID_PHONE,
        message: "Invalid phone number.",
        spoken_message: "Please share your valid 10-digit mobile number.",
        flags: { rescheduled: false },
      }),
    };
  }

  const newStartAt = parseShowroomDateTime(
    parsed.data.requested_date,
    parsed.data.requested_time,
    ctx.location.timezone,
  );
  if (!newStartAt) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.INVALID_DATE_TIME,
        message: "Invalid requested_date or requested_time.",
        spoken_message: "Please repeat the new date and time you would like.",
        flags: { rescheduled: false },
      }),
    };
  }

  if (newStartAt.getTime() <= now.getTime()) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.PAST_APPOINTMENT,
        message: "Requested reschedule time is in the past.",
        spoken_message: "That time has already passed. Please choose an upcoming time.",
        flags: { rescheduled: false },
      }),
    };
  }

  const { endAt: newEndAt, blockedUntil: newBlockedUntil } = computeSlotTimes(
    newStartAt,
    ctx.location.slotDurationMin,
    ctx.location.bufferMin,
  );

  if (
    !isWithinShowroomHours(
      newStartAt,
      newEndAt,
      ctx.location.openTime,
      ctx.location.closeTime,
      ctx.location.timezone,
    )
  ) {
    return {
      httpStatus: 400,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.OUTSIDE_SHOWROOM_HOURS,
        message: "Requested slot is outside showroom hours.",
        spoken_message: `Our showroom is open from ${ctx.location.openTime} to ${ctx.location.closeTime}. Please pick a time during showroom hours.`,
        flags: { rescheduled: false },
      }),
    };
  }

  const txResult = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${ctx.location.id}))`);

    const [customer] = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.locationId, ctx.location.id), eq(customers.phone, phoneNorm.e164!)))
      .limit(1);

    if (!customer) return { outcome: "not_found" as const };

    const findCond = parsed.data.enquiry_id
      ? and(
          eq(enquiries.locationId, ctx.location.id),
          eq(enquiries.customerId, customer.id),
          eq(enquiries.id, parsed.data.enquiry_id),
          eq(enquiries.status, "booked"),
        )
      : parsed.data.calendar_event_id
        ? and(
            eq(enquiries.locationId, ctx.location.id),
            eq(enquiries.customerId, customer.id),
            eq(enquiries.externalCalendarEventId, parsed.data.calendar_event_id),
            eq(enquiries.status, "booked"),
          )
        : and(
            eq(enquiries.locationId, ctx.location.id),
            eq(enquiries.customerId, customer.id),
            eq(enquiries.status, "booked"),
          );

    const [original] = await tx
      .select()
      .from(enquiries)
      .where(findCond)
      .orderBy(desc(enquiries.startAt))
      .limit(1);

    if (!original) return { outcome: "not_found" as const };

    // Exclude original appointment when checking new slot conflicts
    const conflicts = await tx
      .select({ id: enquiries.id })
      .from(enquiries)
      .where(
        and(
          eq(enquiries.locationId, ctx.location.id),
          eq(enquiries.status, "booked"),
          ne(enquiries.id, original.id),
          lt(enquiries.startAt, newBlockedUntil),
          gt(enquiries.blockedUntil, newStartAt),
        ),
      )
      .limit(1);

    if (conflicts.length > 0) {
      return { outcome: "slot_unavailable" as const };
    }

    // Safer reschedule order: create new appointment FIRST, then mark old one rescheduled
    const [newEnquiry] = await tx
      .insert(enquiries)
      .values({
        organizationId: ctx.organization.id,
        dealershipId: ctx.dealership.id,
        locationId: ctx.location.id,
        customerId: customer.id,
        action: "reschedule_appointment",
        carModel: original.carModel,
        requestedDate: formatDateYYYYMMDD(newStartAt, ctx.location.timezone),
        requestedTime: formatTimeHHmm(newStartAt, ctx.location.timezone),
        startAt: newStartAt,
        endAt: newEndAt,
        blockedUntil: newBlockedUntil,
        status: "booked",
        source: original.source,
      })
      .returning();

    await tx
      .update(enquiries)
      .set({
        status: "rescheduled",
        updatedAt: now,
      })
      .where(eq(enquiries.id, original.id));

    return {
      outcome: "ok" as const,
      original,
      newEnquiry: newEnquiry!,
    };
  });

  if (txResult.outcome === "not_found") {
    return {
      httpStatus: 404,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.APPOINTMENT_NOT_FOUND,
        message: "Active appointment not found for reschedule.",
        spoken_message: "I couldn't find an active appointment to reschedule.",
        flags: { rescheduled: false },
      }),
    };
  }

  if (txResult.outcome === "slot_unavailable") {
    return {
      httpStatus: 409,
      body: buildVoiceError({
        action: "reschedule_appointment",
        error_code: VOICE_ERROR_CODES.RESCHEDULE_SLOT_UNAVAILABLE,
        message: "Requested new appointment slot is unavailable.",
        spoken_message:
          "That new time is already booked. Your original appointment is still intact — please pick another time.",
        flags: { rescheduled: false },
      }),
    };
  }

  const spokenTime = formatShowroomTimeSpoken(newStartAt, ctx.location.timezone);
  const calendarSyncJobs: CalendarSyncDescriptor[] = [
    {
      operation: "create",
      enquiryId: txResult.newEnquiry.id,
      locationId: ctx.location.id,
    },
  ];
  if (txResult.original.externalCalendarEventId) {
    calendarSyncJobs.push({
      operation: "delete",
      enquiryId: txResult.original.id,
      locationId: ctx.location.id,
      externalCalendarEventId: txResult.original.externalCalendarEventId,
    });
  }

  return {
    httpStatus: 200,
    body: buildVoiceSuccess({
      action: "reschedule_appointment",
      message: `Appointment rescheduled from ${txResult.original.requestedDate} ${txResult.original.requestedTime} to ${txResult.newEnquiry.requestedDate} ${txResult.newEnquiry.requestedTime}.`,
      spoken_message: `Your ${txResult.newEnquiry.carModel} test drive has been moved to ${txResult.newEnquiry.requestedDate} at ${spokenTime}.`,
      flags: { rescheduled: true },
      data: {
        previous_enquiry_id: txResult.original.id,
        enquiry_id: txResult.newEnquiry.id,
        appointment_start: newStartAt.toISOString(),
        appointment_end: newEndAt.toISOString(),
      },
    }),
    calendarSyncJobs,
  };
}
