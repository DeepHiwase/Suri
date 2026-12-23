import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  alerts,
  billingTransactions,
  enquiries,
  eq,
  followUps,
  plans,
  providerHealthLogs,
  subscriptions,
  type SuriDatabase,
} from "@suri/db";
import { createTestDb, type TestDbContext } from "@suri/db/testing";
import { VOICE_ERROR_CODES } from "@suri/shared";
import {
  bulkCancelLocationAppointments,
  computeGstBreakdown,
  createDealership,
  createLocation,
  createOrganizationWithSubscription,
  ElevenLabsVoiceAdapter,
  executeBookAppointment,
  executeCancelAppointment,
  executeCheckAvailability,
  executeCustomerLookup,
  executeGetCarCatalog,
  executeRescheduleAppointment,
  processBillingWebhookEvent,
  RazorpayBillingAdapter,
  recordCallMinutesUsage,
  SarvamVoiceAdapter,
  upsertCarModel,
  upsertLocationCarOverride,
  VoiceFailoverRouter,
  type VoiceLocationContext,
} from "./index";

let ctx: TestDbContext;
let voiceCtx: VoiceLocationContext;
const FIXED_NOW = new Date("2026-12-23T04:00:00.000Z"); // 09:30 IST

beforeAll(async () => {
  ctx = await createTestDb();

  await ctx.db.insert(plans).values({
    name: "Growth",
    slug: "growth",
    monthlyMinutes: 100,
    maxLocations: 5,
    priceInrPaise: 499900,
    priceUsdCents: 5900,
  });

  const { organization } = await createOrganizationWithSubscription(ctx.db, {
    name: "Patni Group",
    billingEmail: "billing@patni.in",
    planSlug: "growth",
    billingProvider: "razorpay",
  });

  const dealership = await createDealership(ctx.db, {
    organizationId: organization.id,
    name: "Patni Skoda",
    brand: "Skoda",
  });

  const { location } = await createLocation(ctx.db, {
    organizationId: organization.id,
    dealershipId: dealership.id,
    name: "Patni Skoda Nagpur",
    city: "Nagpur",
  });

  const kushaq = await upsertCarModel(ctx.db, {
    organizationId: organization.id,
    dealershipId: dealership.id,
    name: "Skoda Kushaq",
    priceRange: "Rs 10.89L - 18.79L",
    monthlyOffer: "Free 4-Year Maintenance",
    waitingPeriod: "2 weeks",
  });

  await upsertLocationCarOverride(ctx.db, {
    locationId: location.id,
    carModelId: kushaq.id,
    localOffer: "Nagpur Year-End Rs 50,000 Exchange Bonus",
    inStock: true,
  });

  voiceCtx = { organization, dealership, location };
});

afterAll(async () => {
  await ctx.close();
});

describe("@suri/core Voice Tools & Concurrency", () => {
  test("get-car-catalog merges dealership catalog with location override", async () => {
    const res = await executeGetCarCatalog(ctx.db, voiceCtx, { car_model: "Kushaq" });
    expect(res.httpStatus).toBe(200);
    expect("status" in res.body).toBe(false);
    const cars = res.body.data.cars as Array<{ name: string; monthly_offer: string }>;
    expect(cars.length).toBe(1);
    expect(cars[0]!.monthly_offer).toBe("Nagpur Year-End Rs 50,000 Exchange Bonus");
  });

  test("prevents double-booking under 5 concurrent requests for the same slot", async () => {
    const attempts = Array.from({ length: 5 }, (_, idx) =>
      executeBookAppointment(
        ctx.db,
        voiceCtx,
        {
          customer_name: `Caller ${idx}`,
          phone: `987654321${idx}`,
          car_model: "Skoda Kushaq",
          requested_date: "2026-12-26",
          requested_time: "11:00",
        },
        FIXED_NOW,
      ),
    );

    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.httpStatus === 201 && r.body.booked === true);
    const conflicts = results.filter(
      (r) => r.httpStatus === 409 && r.body.error_code === VOICE_ERROR_CODES.SLOT_UNAVAILABLE,
    );

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(4);
  });

  test("check-availability returns 3 alternate slots when slot is busy", async () => {
    const res = await executeCheckAvailability(
      ctx.db,
      voiceCtx,
      {
        customer_name: "Check User",
        phone: "9988776655",
        car_model: "Skoda Slavia",
        requested_date: "2026-12-26",
        requested_time: "11:30",
      },
      FIXED_NOW,
    );
    expect(res.body.success).toBe(true);
    expect(res.body.available).toBe(false);
    const alts = res.body.data.alternative_slots as Array<{ time: string }>;
    expect(alts.length).toBe(3);
  });

  test("reschedule keeps original appointment intact when target slot is busy, then moves when open", async () => {
    // Book a second appointment at 14:00
    const second = await executeBookAppointment(
      ctx.db,
      voiceCtx,
      {
        customer_name: "Amit Sharma",
        phone: "9123456789",
        car_model: "Skoda Slavia",
        requested_date: "2026-12-26",
        requested_time: "14:00",
      },
      FIXED_NOW,
    );
    expect(second.httpStatus).toBe(201);
    const secondId = String(second.body.data.enquiry_id);

    // Attempt to reschedule into occupied 11:00 slot -> must fail & preserve 14:00
    const badMove = await executeRescheduleAppointment(
      ctx.db,
      voiceCtx,
      {
        phone: "9123456789",
        enquiry_id: secondId,
        requested_date: "2026-12-26",
        requested_time: "11:00",
      },
      FIXED_NOW,
    );
    expect(badMove.httpStatus).toBe(409);
    expect(badMove.body.error_code).toBe(VOICE_ERROR_CODES.RESCHEDULE_SLOT_UNAVAILABLE);

    const [stillBooked] = await ctx.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.id, secondId))
      .limit(1);
    expect(stillBooked?.status).toBe("booked");

    // Reschedule into open 16:00 slot -> succeeds and marks old rescheduled
    const goodMove = await executeRescheduleAppointment(
      ctx.db,
      voiceCtx,
      {
        phone: "9123456789",
        enquiry_id: secondId,
        requested_date: "2026-12-26",
        requested_time: "16:00",
      },
      FIXED_NOW,
    );
    expect(goodMove.httpStatus).toBe(200);
    expect(goodMove.body.rescheduled).toBe(true);

    const [oldAfter] = await ctx.db
      .select()
      .from(enquiries)
      .where(eq(enquiries.id, secondId))
      .limit(1);
    expect(oldAfter?.status).toBe("rescheduled");

    // Customer lookup sees updated upcoming appointment
    const lookup = await executeCustomerLookup(ctx.db, voiceCtx, { phone: "9123456789" });
    expect(lookup.body.found).toBe(true);
    const upcoming = lookup.body.data.upcoming_appointment as { requested_time: string };
    expect(upcoming.requested_time).toBe("16:00");

    // Cancel appointment
    const cancelled = await executeCancelAppointment(ctx.db, voiceCtx, { phone: "9123456789" });
    expect(cancelled.body.cancelled).toBe(true);
    const cancelledAgain = await executeCancelAppointment(ctx.db, voiceCtx, {
      phone: "9123456789",
    });
    expect(cancelledAgain.body.already_cancelled).toBe(true);
  });

  test("bulkCancelLocationAppointments cancels booked slots and creates SHOWROOM_CANCELLED follow-ups", async () => {
    await executeBookAppointment(
      ctx.db,
      voiceCtx,
      {
        customer_name: "Holiday Caller",
        phone: "9898989898",
        car_model: "Skoda Kushaq",
        requested_date: "2026-12-27",
        requested_time: "10:30",
      },
      FIXED_NOW,
    );

    const result = await bulkCancelLocationAppointments(ctx.db, {
      locationId: voiceCtx.location.id,
      requestedDate: "2026-12-27",
      cancellationReason: "Showroom closed for public holiday",
    });

    expect(result.cancelledEnquiries.length).toBe(1);
    expect(result.createdFollowUps.length).toBe(1);
    expect(result.createdFollowUps[0]!.reason).toBe("SHOWROOM_CANCELLED");

    const pendingFollowUps = await ctx.db
      .select()
      .from(followUps)
      .where(eq(followUps.locationId, voiceCtx.location.id));
    expect(pendingFollowUps.length).toBeGreaterThanOrEqual(1);
  });
});

describe("@suri/core Adapters, Failover, Billing & Quota", () => {
  test("VoiceFailoverRouter fails over from Sarvam 500 to ElevenLabs and opens circuit", async () => {
    const failingSarvam = new SarvamVoiceAdapter({
      apiKey: "test-key",
      fetchFn: async () => new Response("upstream error", { status: 500 }),
    });
    const healthyEleven = new ElevenLabsVoiceAdapter({
      apiKey: "el-test-key",
      fetchFn: async () =>
        new Response(JSON.stringify({ conversation_id: "el_conv_999" }), { status: 200 }),
    });

    const router = new VoiceFailoverRouter(
      { sarvam: failingSarvam, elevenlabs: healthyEleven },
      { failureThreshold: 2, cooldownMs: 60_000 },
    );

    const res1 = await router.placeOutboundWithFailover({
      db: ctx.db,
      primaryProvider: "sarvam",
      fallbackProvider: "elevenlabs",
      primaryAgentId: "sarvam_ngp",
      fallbackAgentId: "el_ngp",
      request: {
        locationId: voiceCtx.location.id,
        toPhone: "+919876543210",
        reason: "APPOINTMENT_REMINDER",
        contextVariables: { customerName: "Rahul" },
      },
    });

    expect(res1.usedFallback).toBe(true);
    expect(res1.provider).toBe("elevenlabs");
    expect(res1.providerCallId).toBe("el_conv_999");
    expect(router.isCircuitOpen("sarvam")).toBe(false);

    // Second failure opens the circuit breaker
    await router.placeOutboundWithFailover({
      db: ctx.db,
      primaryProvider: "sarvam",
      fallbackProvider: "elevenlabs",
      primaryAgentId: "sarvam_ngp",
      fallbackAgentId: "el_ngp",
      request: {
        locationId: voiceCtx.location.id,
        toPhone: "+919876543210",
        reason: "APPOINTMENT_REMINDER",
        contextVariables: { customerName: "Rahul" },
      },
    });
    expect(router.isCircuitOpen("sarvam")).toBe(true);

    const healthRows = await ctx.db.select().from(providerHealthLogs);
    expect(healthRows.some((h) => h.providerName === "sarvam" && h.status === "DOWN")).toBe(true);
  });

  test("billing webhook is idempotent and computes 18% GST for INR", async () => {
    const adapter = new RazorpayBillingAdapter();
    const event = adapter.normalizeSubscriptionEvent({
      event_id: "evt_rzp_unique_1",
      event: "subscription.charged",
      subscription_id: "sub_rzp_1",
      customer_id: "cust_rzp_1",
      payment_id: "pay_rzp_1",
      amount: 499900,
      currency: "INR",
      notes: {
        organization_id: voiceCtx.organization.id,
        plan_slug: "growth",
      },
    });

    const first = await processBillingWebhookEvent(ctx.db, event);
    expect(first.duplicate).toBe(false);

    const replay = await processBillingWebhookEvent(ctx.db, event);
    expect(replay.duplicate).toBe(true);

    const txs = await ctx.db
      .select()
      .from(billingTransactions)
      .where(eq(billingTransactions.gatewayTransactionId, "pay_rzp_1"));
    expect(txs.length).toBe(1);

    const gst = computeGstBreakdown(499900, "INR");
    expect(txs[0]!.cgstAmount).toBe(gst.cgstAmount);
    expect(txs[0]!.sgstAmount).toBe(gst.sgstAmount);
    expect(txs[0]!.totalAmount).toBe(gst.totalAmount);
  });

  test("records call minutes, fires 80%/100% alerts, and blocks booking gracefully on quota_exceeded", async () => {
    // 85 minutes used -> crosses 80% of 100
    await recordCallMinutesUsage(ctx.db, voiceCtx.organization.id, 85 * 60);
    // +20 minutes -> 105 minutes -> crosses 100%
    await recordCallMinutesUsage(ctx.db, voiceCtx.organization.id, 20 * 60);

    const quotaAlerts = await ctx.db
      .select()
      .from(alerts)
      .where(eq(alerts.organizationId, voiceCtx.organization.id));
    expect(quotaAlerts.length).toBe(2);

    const res = await executeBookAppointment(
      ctx.db,
      voiceCtx,
      {
        customer_name: "Over Quota Caller",
        phone: "9777777777",
        car_model: "Skoda Kushaq",
        requested_date: "2026-12-28",
        requested_time: "12:00",
      },
      FIXED_NOW,
    );
    expect(res.httpStatus).toBe(200);
    expect(res.body.success).toBe(false);
    expect(res.body.error_code).toBe(VOICE_ERROR_CODES.QUOTA_EXCEEDED);
    expect(res.body.spoken_message.length).toBeGreaterThan(10);

    // Reset minutes for downstream tests if needed
    await ctx.db
      .update(subscriptions)
      .set({ minutesUsed: 0 })
      .where(eq(subscriptions.organizationId, voiceCtx.organization.id));
  });
});
