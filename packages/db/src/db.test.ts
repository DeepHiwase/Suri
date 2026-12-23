import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestDb, type TestDbContext } from "./test-utils";
import {
  billingEvents,
  callLogs,
  customers,
  dealerships,
  locations,
  organizations,
} from "./schema";

let ctx: TestDbContext;

beforeAll(async () => {
  ctx = await createTestDb();
});

afterAll(async () => {
  await ctx.close();
});

describe("@suri/db PostgreSQL schema", () => {
  test("creates 3-level hierarchy with UUIDs and enforces per-location customer uniqueness", async () => {
    const [org] = await ctx.db
      .insert(organizations)
      .values({ name: "Patni Group", slug: "patni-group" })
      .returning();
    expect(org?.id).toMatch(/^[0-9a-f-]{36}$/i);

    const [skoda] = await ctx.db
      .insert(dealerships)
      .values({
        organizationId: org!.id,
        name: "Patni Skoda",
        brand: "Skoda",
        slug: "patni-skoda",
      })
      .returning();

    const [nagpur, amravati] = await ctx.db
      .insert(locations)
      .values([
        {
          organizationId: org!.id,
          dealershipId: skoda!.id,
          name: "Patni Skoda Nagpur",
          slug: "nagpur",
          city: "Nagpur",
          apiKeyHash: "hash_ngp_1",
          apiKeyPrefix: "suri_ngp",
        },
        {
          organizationId: org!.id,
          dealershipId: skoda!.id,
          name: "Patni Skoda Amravati",
          slug: "amravati",
          city: "Amravati",
          apiKeyHash: "hash_amr_1",
          apiKeyPrefix: "suri_amr",
        },
      ])
      .returning();

    // Same phone number in two different showrooms is allowed
    const [c1] = await ctx.db
      .insert(customers)
      .values({
        organizationId: org!.id,
        dealershipId: skoda!.id,
        locationId: nagpur!.id,
        phone: "+919876543210",
        customerName: "Rahul Patil",
      })
      .returning();

    const [c2] = await ctx.db
      .insert(customers)
      .values({
        organizationId: org!.id,
        dealershipId: skoda!.id,
        locationId: amravati!.id,
        phone: "+919876543210",
        customerName: "Rahul Patil",
      })
      .returning();

    expect(c1!.id).not.toBe(c2!.id);

    // Duplicate phone in the same showroom must fail
    await expect(
      ctx.db.insert(customers).values({
        organizationId: org!.id,
        dealershipId: skoda!.id,
        locationId: nagpur!.id,
        phone: "+919876543210",
      }),
    ).rejects.toThrow();

    // Idempotent providerCallId uniqueness
    await ctx.db.insert(callLogs).values({
      organizationId: org!.id,
      dealershipId: skoda!.id,
      locationId: nagpur!.id,
      customerId: c1!.id,
      providerCallId: "sarvam_call_001",
      voiceProvider: "sarvam",
    });

    await expect(
      ctx.db.insert(callLogs).values({
        organizationId: org!.id,
        dealershipId: skoda!.id,
        locationId: nagpur!.id,
        customerId: c1!.id,
        providerCallId: "sarvam_call_001",
        voiceProvider: "sarvam",
      }),
    ).rejects.toThrow();

    // Idempotent billing externalEventId uniqueness
    await ctx.db.insert(billingEvents).values({
      provider: "razorpay",
      externalEventId: "evt_rzp_1",
      eventType: "subscription.charged",
      payload: { ok: true },
    });

    await expect(
      ctx.db.insert(billingEvents).values({
        provider: "razorpay",
        externalEventId: "evt_rzp_1",
        eventType: "subscription.charged",
        payload: { ok: true },
      }),
    ).rejects.toThrow();
  });
});
