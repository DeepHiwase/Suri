import {
  and,
  billingEvents,
  billingTransactions,
  callLogs,
  customers,
  dealerNotes,
  desc,
  enquiries,
  eq,
  followUps,
  inArray,
  locations,
  plans,
  subscriptions,
  type SuriDatabase,
} from "@suri/db";
import type { LeadStage } from "@suri/shared";
import { computeGstBreakdown, type NormalizedBillingEvent } from "../adapters/billing";

export async function listCustomersByScope(
  db: SuriDatabase,
  params: {
    locationIds: string[];
    leadStage?: LeadStage;
    limit?: number;
  },
) {
  if (params.locationIds.length === 0) return [];
  const cond = params.leadStage
    ? and(
        inArray(customers.locationId, params.locationIds),
        eq(customers.leadStage, params.leadStage),
      )
    : inArray(customers.locationId, params.locationIds);

  return db
    .select()
    .from(customers)
    .where(cond)
    .orderBy(desc(customers.updatedAt))
    .limit(params.limit ?? 100);
}

export async function getCustomerDetail(
  db: SuriDatabase,
  customerId: string,
  allowedLocationIds: string[],
) {
  if (allowedLocationIds.length === 0) return null;
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, customerId), inArray(customers.locationId, allowedLocationIds)))
    .limit(1);

  if (!customer) return null;

  const [customerEnquiries, customerCalls, notes] = await Promise.all([
    db
      .select()
      .from(enquiries)
      .where(eq(enquiries.customerId, customer.id))
      .orderBy(desc(enquiries.startAt)),
    db
      .select()
      .from(callLogs)
      .where(eq(callLogs.customerId, customer.id))
      .orderBy(desc(callLogs.createdAt)),
    db
      .select()
      .from(dealerNotes)
      .where(eq(dealerNotes.customerId, customer.id))
      .orderBy(desc(dealerNotes.createdAt)),
  ]);

  return {
    customer,
    enquiries: customerEnquiries,
    callLogs: customerCalls,
    dealerNotes: notes,
  };
}

export async function addDealerNote(
  db: SuriDatabase,
  input: {
    organizationId: string;
    locationId: string;
    customerId: string;
    authorUserId: string;
    note: string;
  },
) {
  const [created] = await db
    .insert(dealerNotes)
    .values({
      organizationId: input.organizationId,
      locationId: input.locationId,
      customerId: input.customerId,
      authorUserId: input.authorUserId,
      note: input.note,
    })
    .returning();
  return created!;
}

export async function bulkCancelLocationAppointments(
  db: SuriDatabase,
  input: {
    locationId: string;
    requestedDate?: string;
    enquiryIds?: string[];
    cancellationReason: string;
    scheduleCallsAt?: Date;
  },
) {
  const scheduleTime = input.scheduleCallsAt ?? new Date();

  return db.transaction(async (tx) => {
    const [loc] = await tx
      .select()
      .from(locations)
      .where(eq(locations.id, input.locationId))
      .limit(1);
    if (!loc) {
      throw new Error(`Location ${input.locationId} not found`);
    }

    const baseCond =
      input.enquiryIds && input.enquiryIds.length > 0
        ? and(
            eq(enquiries.locationId, input.locationId),
            eq(enquiries.status, "booked"),
            inArray(enquiries.id, input.enquiryIds),
          )
        : input.requestedDate
          ? and(
              eq(enquiries.locationId, input.locationId),
              eq(enquiries.status, "booked"),
              eq(enquiries.requestedDate, input.requestedDate),
            )
          : and(eq(enquiries.locationId, input.locationId), eq(enquiries.status, "booked"));

    const toCancel = await tx.select().from(enquiries).where(baseCond);
    if (toCancel.length === 0) {
      return { cancelledEnquiries: [], createdFollowUps: [] };
    }

    const cancelledIds = toCancel.map((e) => e.id);
    const updatedEnquiries = await tx
      .update(enquiries)
      .set({
        status: "cancelled",
        cancellationReason: input.cancellationReason,
        updatedAt: new Date(),
      })
      .where(inArray(enquiries.id, cancelledIds))
      .returning();

    const followUpRows = toCancel.map((enq) => ({
      organizationId: enq.organizationId,
      dealershipId: enq.dealershipId,
      locationId: enq.locationId,
      customerId: enq.customerId,
      enquiryId: enq.id,
      scheduledFor: scheduleTime,
      reason: "SHOWROOM_CANCELLED",
      status: "PENDING",
      metadata: {
        cancellationReason: input.cancellationReason,
        originalDate: enq.requestedDate,
        originalTime: enq.requestedTime,
        carModel: enq.carModel,
      },
    }));

    const createdFollowUps = await tx.insert(followUps).values(followUpRows).returning();
    return {
      cancelledEnquiries: updatedEnquiries,
      createdFollowUps,
    };
  });
}

export async function processBillingWebhookEvent(
  db: SuriDatabase,
  event: NormalizedBillingEvent,
): Promise<{ duplicate: boolean; subscriptionId?: string }> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ id: billingEvents.id })
      .from(billingEvents)
      .where(eq(billingEvents.externalEventId, event.externalEventId))
      .limit(1);

    if (existing[0]) {
      return { duplicate: true };
    }

    await tx.insert(billingEvents).values({
      provider: event.provider,
      externalEventId: event.externalEventId,
      eventType: event.eventType,
      payload: event.rawPayload,
    });

    if (!event.organizationId) {
      return { duplicate: false };
    }

    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.organizationId, event.organizationId))
      .limit(1);

    let subscriptionId = sub?.id;

    let planId = sub?.planId;
    if (event.planSlug) {
      const [p] = await tx.select().from(plans).where(eq(plans.slug, event.planSlug)).limit(1);
      if (p) planId = p.id;
    }

    const now = new Date();
    const nextPeriodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60_000);

    if (sub) {
      await tx
        .update(subscriptions)
        .set({
          provider: event.provider,
          planId: planId ?? sub.planId,
          externalSubId: event.externalSubId ?? sub.externalSubId,
          externalCustomerId: event.externalCustomerId ?? sub.externalCustomerId,
          status: event.subscriptionStatus ?? sub.status,
          minutesUsed: event.resetQuota ? 0 : sub.minutesUsed,
          alert80Sent: event.resetQuota ? false : sub.alert80Sent,
          alert100Sent: event.resetQuota ? false : sub.alert100Sent,
          currentPeriodStart: event.resetQuota ? now : sub.currentPeriodStart,
          currentPeriodEnd: event.resetQuota ? nextPeriodEnd : sub.currentPeriodEnd,
          updatedAt: now,
        })
        .where(eq(subscriptions.id, sub.id));
    } else if (planId) {
      const [inserted] = await tx
        .insert(subscriptions)
        .values({
          organizationId: event.organizationId,
          planId,
          provider: event.provider,
          externalSubId: event.externalSubId,
          externalCustomerId: event.externalCustomerId,
          status: event.subscriptionStatus ?? "active",
          minutesUsed: 0,
          currentPeriodStart: now,
          currentPeriodEnd: nextPeriodEnd,
        })
        .returning();
      subscriptionId = inserted?.id;
    }

    if (event.transaction) {
      const gst = computeGstBreakdown(event.transaction.baseAmount, event.transaction.currency);
      await tx
        .insert(billingTransactions)
        .values({
          organizationId: event.organizationId,
          subscriptionId: subscriptionId ?? null,
          provider: event.provider,
          gatewayTransactionId: event.transaction.gatewayTransactionId,
          baseAmount: gst.baseAmount,
          cgstAmount: gst.cgstAmount,
          sgstAmount: gst.sgstAmount,
          totalAmount: gst.totalAmount,
          currency: event.transaction.currency,
          status: event.transaction.status,
          invoiceUrl: event.transaction.invoiceUrl,
        })
        .onConflictDoNothing();
    }

    return { duplicate: false, subscriptionId };
  });
}
