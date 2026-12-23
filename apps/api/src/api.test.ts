import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createAuth } from "@suri/auth";
import { createDefaultBillingRegistry, createDefaultVoiceRouter } from "@suri/core";
import { eq, memberAccess, members, users } from "@suri/db";
import { createTestDb, type TestDbContext } from "@suri/db/testing";
import { ROLES, VOICE_ERROR_CODES } from "@suri/shared";
import { createApp } from "./app";

let ctx: TestDbContext;
let app: ReturnType<typeof createApp>;

function jsonReq(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`http://localhost:3001${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function getReq(path: string, headers: Record<string, string> = {}) {
  return new Request(`http://localhost:3001${path}`, {
    method: "GET",
    headers,
  });
}

beforeAll(async () => {
  ctx = await createTestDb();
  const auth = createAuth(ctx.db, {
    secret: "api-test-secret-0123456789abcdef0123456789abcdef",
    baseURL: "http://localhost:3001",
  });
  app = createApp({
    db: ctx.db,
    auth,
    voiceRouter: createDefaultVoiceRouter(),
    billingRegistry: createDefaultBillingRegistry(),
  });
});

afterAll(async () => {
  await ctx.close();
});

describe("@suri/api End-to-End Backend API", () => {
  let superToken = "";
  let orgId = "";
  let dealershipId = "";
  let nagpurId = "";
  let amravatiId = "";
  let nagpurApiKey = "";
  let ngpStaffToken = "";

  test("GET /health returns ok", async () => {
    const res = await app.request(getReq("/health"));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean };
    expect(json.ok).toBe(true);
  });

  test("Super-admin onboarding: signup, plan, org, dealership, locations, phone pool, catalog", async () => {
    // 1. Sign up via Better Auth endpoint
    const signUpRes = await app.request(
      jsonReq("/api/auth/sign-up/email", {
        name: "Suri Root",
        email: "root@suri.ai",
        password: "SuperPassword123!",
      }),
    );
    expect(signUpRes.status).toBe(200);
    const signUpJson = (await signUpRes.json()) as { user: { id: string }; token: string };
    superToken = signUpJson.token;
    expect(superToken).toBeTruthy();

    // Promote to super_admin
    await ctx.db
      .update(users)
      .set({ role: ROLES.SUPER_ADMIN })
      .where(eq(users.id, signUpJson.user.id));

    const authHeaders = { authorization: `Bearer ${superToken}` };

    // 2. Create Plan
    const planRes = await app.request(
      jsonReq(
        "/api/v1/admin/plans",
        {
          name: "Growth",
          slug: "growth",
          monthlyMinutes: 500,
          maxLocations: 10,
          priceInrPaise: 499900,
          priceUsdCents: 5900,
        },
        authHeaders,
      ),
    );
    expect(planRes.status).toBe(201);

    // 3. Create Organization (Patni Group)
    const orgRes = await app.request(
      jsonReq(
        "/api/v1/admin/organizations",
        {
          name: "Patni Group",
          billingEmail: "owner@patni.in",
          planSlug: "growth",
          billingProvider: "razorpay",
        },
        authHeaders,
      ),
    );
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as { organization: { id: string } };
    orgId = orgJson.organization.id;

    // 4. Create Dealership (Patni Skoda)
    const dealerRes = await app.request(
      jsonReq(
        "/api/v1/dealerships",
        {
          organizationId: orgId,
          name: "Patni Skoda",
          brand: "Skoda",
        },
        authHeaders,
      ),
    );
    expect(dealerRes.status).toBe(201);
    dealershipId = ((await dealerRes.json()) as { dealership: { id: string } }).dealership.id;

    // 5. Create 2 Locations (Nagpur & Amravati)
    const ngpRes = await app.request(
      jsonReq(
        "/api/v1/locations",
        {
          dealershipId,
          name: "Patni Skoda Nagpur",
          city: "Nagpur",
        },
        authHeaders,
      ),
    );
    expect(ngpRes.status).toBe(201);
    const ngpJson = (await ngpRes.json()) as {
      location: { id: string };
      rawApiKey: string;
    };
    nagpurId = ngpJson.location.id;
    nagpurApiKey = ngpJson.rawApiKey;
    expect(nagpurApiKey.startsWith("suri_live_")).toBe(true);

    const amrRes = await app.request(
      jsonReq(
        "/api/v1/locations",
        {
          dealershipId,
          name: "Patni Skoda Amravati",
          city: "Amravati",
        },
        authHeaders,
      ),
    );
    expect(amrRes.status).toBe(201);
    amravatiId = ((await amrRes.json()) as { location: { id: string } }).location.id;

    // 6. Assign Phone Number
    const phoneRes = await app.request(
      jsonReq(
        "/api/v1/admin/phone-numbers/assign",
        {
          e164Number: "+917122223333",
          telephonyProvider: "sarvam",
          locationId: nagpurId,
        },
        authHeaders,
      ),
    );
    expect(phoneRes.status).toBe(201);

    // 7. Add Car Model -> auto-syncs prompts
    const carRes = await app.request(
      jsonReq(
        "/api/v1/catalog/cars",
        {
          dealershipId,
          name: "Skoda Kushaq",
          priceRange: "Rs 10.89L - 18.79L",
          monthlyOffer: "Rs 40,000 Monsoon Bonus",
        },
        authHeaders,
      ),
    );
    expect(carRes.status).toBe(201);
  });

  test("Voice Tool API enforces x-api-key and standardized response contract without status field", async () => {
    const unauth = await app.request(
      jsonReq("/api/v1/tools/customer-lookup", { phone: "9876543210" }),
    );
    expect(unauth.status).toBe(401);
    const unauthBody = (await unauth.json()) as Record<string, unknown>;
    expect("status" in unauthBody).toBe(false);
    expect(unauthBody.error_code).toBe(VOICE_ERROR_CODES.UNAUTHORIZED);

    const keyHeaders = { "x-api-key": nagpurApiKey };

    const catRes = await app.request(jsonReq("/api/v1/tools/get-car-catalog", {}, keyHeaders));
    expect(catRes.status).toBe(200);
    const catJson = (await catRes.json()) as { data: { cars: Array<{ name: string }> } };
    expect(catJson.data.cars[0]!.name).toBe("Skoda Kushaq");

    // Future date far ahead of real clock
    const futureDate = "2027-06-15";

    const availRes = await app.request(
      jsonReq(
        "/api/v1/tools/check-availability",
        {
          customer_name: "Priya Joshi",
          phone: "9876501234",
          car_model: "Skoda Kushaq",
          requested_date: futureDate,
          requested_time: "11:00",
        },
        keyHeaders,
      ),
    );
    expect(availRes.status).toBe(200);
    const availJson = (await availRes.json()) as Record<string, unknown>;
    expect("status" in availJson).toBe(false);
    expect(availJson.available).toBe(true);

    const bookRes = await app.request(
      jsonReq(
        "/api/v1/tools/book-appointment",
        {
          customer_name: "Priya Joshi",
          phone: "9876501234",
          car_model: "Skoda Kushaq",
          requested_date: futureDate,
          requested_time: "11:00",
        },
        keyHeaders,
      ),
    );
    expect(bookRes.status).toBe(201);
    const bookJson = (await bookRes.json()) as { booked: boolean; data: { enquiry_id: string } };
    expect("status" in bookJson).toBe(false);
    expect(bookJson.booked).toBe(true);

    const reschedRes = await app.request(
      jsonReq(
        "/api/v1/tools/reschedule-appointment",
        {
          phone: "9876501234",
          enquiry_id: bookJson.data.enquiry_id,
          requested_date: futureDate,
          requested_time: "15:00",
        },
        keyHeaders,
      ),
    );
    expect(reschedRes.status).toBe(200);
    expect(((await reschedRes.json()) as { rescheduled: boolean }).rescheduled).toBe(true);
  });

  test("Voice & Billing webhooks are idempotent", async () => {
    const voicePayload = {
      call_id: "sarvam_e2e_1",
      customer_phone: "9876501234",
      customer_name: "Priya Joshi",
      duration_seconds: 95,
      transcript: "I booked the Kushaq test drive, looking for 15 lakh budget.",
      metadata: { location_id: nagpurId },
    };

    const w1 = await app.request(jsonReq("/api/v1/webhooks/voice/sarvam", voicePayload));
    expect(w1.status).toBe(200);
    expect(((await w1.json()) as { duplicate: boolean }).duplicate).toBe(false);

    const w2 = await app.request(jsonReq("/api/v1/webhooks/voice/sarvam", voicePayload));
    expect(w2.status).toBe(200);
    expect(((await w2.json()) as { duplicate: boolean }).duplicate).toBe(true);

    const billingPayload = {
      event_id: "evt_rzp_e2e_1",
      event: "subscription.charged",
      subscription_id: "sub_e2e",
      payment_id: "pay_e2e",
      amount: 499900,
      currency: "INR",
      notes: { organization_id: orgId, plan_slug: "growth" },
    };

    const b1 = await app.request(jsonReq("/api/v1/webhooks/billing/razorpay", billingPayload));
    expect(b1.status).toBe(200);
    expect(((await b1.json()) as { duplicate: boolean }).duplicate).toBe(false);

    const b2 = await app.request(jsonReq("/api/v1/webhooks/billing/razorpay", billingPayload));
    expect(b2.status).toBe(200);
    expect(((await b2.json()) as { duplicate: boolean }).duplicate).toBe(true);
  });

  test("Tenant isolation: Nagpur staff cannot access Amravati or Super-Admin routes, and can bulk-cancel Nagpur", async () => {
    const staffSignUp = await app.request(
      jsonReq("/api/auth/sign-up/email", {
        name: "Nagpur Staff",
        email: "staff.ngp@patni.in",
        password: "StaffPassword123!",
      }),
    );
    const staffJson = (await staffSignUp.json()) as { user: { id: string }; token: string };
    ngpStaffToken = staffJson.token;

    const [member] = await ctx.db
      .insert(members)
      .values({ organizationId: orgId, userId: staffJson.user.id, role: "member" })
      .returning();

    await ctx.db.insert(memberAccess).values({
      memberId: member!.id,
      organizationId: orgId,
      dealershipId,
      locationId: nagpurId,
      role: ROLES.LOCATION_STAFF,
    });

    const staffHeaders = {
      authorization: `Bearer ${ngpStaffToken}`,
      "x-organization-id": orgId,
    };

    // Blocked from super-admin
    const adminAttempt = await app.request(getReq("/api/v1/admin/organizations", staffHeaders));
    expect(adminAttempt.status).toBe(403);

    // Blocked from Amravati showroom
    const amrAttempt = await app.request(
      getReq(`/api/v1/customers?locationId=${amravatiId}`, staffHeaders),
    );
    expect(amrAttempt.status).toBe(403);

    // Allowed on Nagpur showroom
    const ngpCustomersRes = await app.request(
      getReq(`/api/v1/customers?locationId=${nagpurId}`, staffHeaders),
    );
    expect(ngpCustomersRes.status).toBe(200);
    const ngpCustomers = (await ngpCustomersRes.json()) as { customers: Array<{ id: string }> };
    expect(ngpCustomers.customers.length).toBe(1);

    // Add dealer note
    const noteRes = await app.request(
      jsonReq(
        `/api/v1/customers/${ngpCustomers.customers[0]!.id}/notes`,
        { note: "Customer prefers White Kushaq Prestige." },
        staffHeaders,
      ),
    );
    expect(noteRes.status).toBe(201);

    // Bulk cancel Nagpur appointments on 2027-06-15 -> creates follow-ups
    const bulkRes = await app.request(
      jsonReq(
        "/api/v1/enquiries/bulk-cancel",
        {
          locationId: nagpurId,
          requestedDate: "2027-06-15",
          cancellationReason: "Showroom closed for annual event",
        },
        staffHeaders,
      ),
    );
    expect(bulkRes.status).toBe(200);
    const bulkJson = (await bulkRes.json()) as {
      cancelledCount: number;
      followUpsCreated: number;
    };
    expect(bulkJson.cancelledCount).toBe(1);
    expect(bulkJson.followUpsCreated).toBe(1);
  });
});
