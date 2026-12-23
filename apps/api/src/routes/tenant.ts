import { zValidator } from "@hono/zod-validator";
import {
  assertDealershipAccess,
  assertLocationAccess,
  assertOrganizationAccess,
  AuthError,
} from "@suri/auth";
import {
  addDealerNote,
  bulkCancelLocationAppointments,
  createDealership,
  createLocation,
  getCustomerDetail,
  listCustomersByScope,
  upsertCarModel,
  upsertLocationCarOverride,
} from "@suri/core";
import {
  and,
  callLogs,
  carModels,
  dealerships,
  desc,
  enquiries,
  eq,
  followUps,
  inArray,
  locations,
  organizations,
  plans,
  subscriptions,
} from "@suri/db";
import type { BillingProviderName, LeadStage } from "@suri/shared";
import {
  processSingleFollowUp,
  runBulkCancelFanOut,
  runDealerNoteResummary,
  runPromptSync,
} from "@suri/workflows";
import { Hono } from "hono";
import { z } from "zod";
import { requireSessionAndScope, type AppEnv } from "../middleware";

const createDealershipSchema = z.object({
  organizationId: z.string().uuid().optional(),
  name: z.string().min(1),
  brand: z.string().min(1),
  slug: z.string().optional(),
  systemPromptBase: z.string().optional(),
});

const createLocationSchema = z.object({
  dealershipId: z.string().uuid(),
  name: z.string().min(1),
  city: z.string().min(1),
  address: z.string().optional(),
  phone: z.string().optional(),
  timezone: z.string().optional(),
  openTime: z.string().optional(),
  closeTime: z.string().optional(),
  slotDurationMin: z.number().int().positive().optional(),
  bufferMin: z.number().int().nonnegative().optional(),
});

const upsertCarSchema = z.object({
  dealershipId: z.string().uuid(),
  name: z.string().min(1),
  priceRange: z.string().min(1),
  monthlyOffer: z.string().optional(),
  waitingPeriod: z.string().optional(),
  specsSummary: z.string().optional(),
  isTestDriveAvailable: z.boolean().optional(),
});

const locationCarOverrideSchema = z.object({
  localOffer: z.string().optional(),
  inStock: z.boolean().optional(),
  testDriveAvailable: z.boolean().optional(),
  customNotes: z.string().optional(),
});

const bulkCancelSchema = z.object({
  locationId: z.string().uuid(),
  requestedDate: z.string().optional(),
  enquiryIds: z.array(z.string().uuid()).optional(),
  cancellationReason: z.string().min(1),
});

const dealerNoteSchema = z.object({
  note: z.string().min(1),
});

const checkoutSchema = z.object({
  planSlug: z.string().min(1),
  provider: z.enum(["razorpay", "stripe", "polar", "dodo"]).optional(),
  currency: z.enum(["INR", "USD"]).default("INR"),
  successUrl: z.string().url(),
  cancelUrl: z.string().url(),
});

export function createTenantRoutes() {
  const app = new Hono<AppEnv>();
  app.use("*", requireSessionAndScope);

  app.get("/me", async (c) => {
    const session = c.get("session");
    const scope = c.get("scope");
    return c.json({ user: session.user, scope });
  });

  app.get("/dealerships", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (scope.isSuperAdmin) {
      return c.json({ dealerships: await db.select().from(dealerships) });
    }
    if (!scope.activeOrganizationId || scope.allowedDealershipIds.length === 0) {
      return c.json({ dealerships: [] });
    }
    const rows = await db
      .select()
      .from(dealerships)
      .where(
        and(
          eq(dealerships.organizationId, scope.activeOrganizationId),
          inArray(dealerships.id, scope.allowedDealershipIds),
        ),
      );
    return c.json({ dealerships: rows });
  });

  app.post("/dealerships", zValidator("json", createDealershipSchema), async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    const body = c.req.valid("json");
    const orgId = body.organizationId ?? scope.activeOrganizationId;
    if (!orgId) throw new AuthError(403, "No active organization");
    assertOrganizationAccess(scope, orgId);
    if (!scope.orgWideAccess && !scope.isSuperAdmin) {
      throw new AuthError(403, "Organization admin privileges required");
    }

    const dealership = await createDealership(db, {
      organizationId: orgId,
      name: body.name,
      brand: body.brand,
      slug: body.slug,
      systemPromptBase: body.systemPromptBase,
    });
    return c.json({ dealership }, 201);
  });

  app.get("/locations", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (scope.isSuperAdmin) {
      return c.json({ locations: await db.select().from(locations) });
    }
    if (scope.allowedLocationIds.length === 0) {
      return c.json({ locations: [] });
    }
    const rows = await db
      .select()
      .from(locations)
      .where(inArray(locations.id, scope.allowedLocationIds));
    return c.json({ locations: rows });
  });

  app.post("/locations", zValidator("json", createLocationSchema), async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    const body = c.req.valid("json");
    assertDealershipAccess(scope, body.dealershipId);
    if (!scope.canManageTeam) {
      throw new AuthError(403, "Insufficient permissions to create location");
    }

    const [dealer] = await db
      .select()
      .from(dealerships)
      .where(eq(dealerships.id, body.dealershipId))
      .limit(1);
    if (!dealer) return c.json({ error: "Dealership not found" }, 404);

    const created = await createLocation(db, {
      organizationId: dealer.organizationId,
      dealershipId: dealer.id,
      name: body.name,
      city: body.city,
      address: body.address,
      phone: body.phone,
      timezone: body.timezone,
      openTime: body.openTime,
      closeTime: body.closeTime,
      slotDurationMin: body.slotDurationMin,
      bufferMin: body.bufferMin,
    });

    return c.json(created, 201);
  });

  app.get("/catalog/cars", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (scope.isSuperAdmin) {
      return c.json({ cars: await db.select().from(carModels) });
    }
    if (scope.allowedDealershipIds.length === 0) {
      return c.json({ cars: [] });
    }
    const rows = await db
      .select()
      .from(carModels)
      .where(inArray(carModels.dealershipId, scope.allowedDealershipIds));
    return c.json({ cars: rows });
  });

  app.post("/catalog/cars", zValidator("json", upsertCarSchema), async (c) => {
    const deps = c.get("deps");
    const scope = c.get("scope");
    const body = c.req.valid("json");
    assertDealershipAccess(scope, body.dealershipId);
    if (!scope.canEditCatalog) {
      throw new AuthError(403, "Insufficient permissions to edit car catalog");
    }

    const [dealer] = await deps.db
      .select()
      .from(dealerships)
      .where(eq(dealerships.id, body.dealershipId))
      .limit(1);
    if (!dealer) return c.json({ error: "Dealership not found" }, 404);

    const car = await upsertCarModel(deps.db, {
      organizationId: dealer.organizationId,
      dealershipId: dealer.id,
      name: body.name,
      priceRange: body.priceRange,
      monthlyOffer: body.monthlyOffer,
      waitingPeriod: body.waitingPeriod,
      specsSummary: body.specsSummary,
      isTestDriveAvailable: body.isTestDriveAvailable,
    });

    // Trigger prompt sync across dealership locations
    const dealerLocs = await deps.db
      .select({ id: locations.id })
      .from(locations)
      .where(eq(locations.dealershipId, dealer.id));

    for (const loc of dealerLocs) {
      if (deps.workflowDispatcher) {
        await deps.workflowDispatcher.send({
          name: "suri/prompt.sync",
          data: { locationId: loc.id },
        });
      } else {
        await runPromptSync({ db: deps.db, voiceRouter: deps.voiceRouter }, loc.id);
      }
    }

    return c.json({ car }, 201);
  });

  app.put(
    "/catalog/locations/:locationId/overrides/:carModelId",
    zValidator("json", locationCarOverrideSchema),
    async (c) => {
      const deps = c.get("deps");
      const scope = c.get("scope");
      const locationId = c.req.param("locationId");
      const carModelId = c.req.param("carModelId");
      assertLocationAccess(scope, locationId);
      if (!scope.canEditCatalog) {
        throw new AuthError(403, "Insufficient permissions to edit location offer override");
      }

      const body = c.req.valid("json");
      const override = await upsertLocationCarOverride(deps.db, {
        locationId,
        carModelId,
        ...body,
      });

      if (deps.workflowDispatcher) {
        await deps.workflowDispatcher.send({ name: "suri/prompt.sync", data: { locationId } });
      } else {
        await runPromptSync({ db: deps.db, voiceRouter: deps.voiceRouter }, locationId);
      }

      return c.json({ override });
    },
  );

  app.get("/customers", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    const stage = c.req.query("leadStage") as LeadStage | undefined;
    const requestedLocationId = c.req.query("locationId");

    let locationIds = scope.allowedLocationIds;
    if (scope.isSuperAdmin) {
      const allLocs = await db.select({ id: locations.id }).from(locations);
      locationIds = allLocs.map((l) => l.id);
    }
    if (requestedLocationId) {
      assertLocationAccess(scope, requestedLocationId);
      locationIds = [requestedLocationId];
    }

    const rows = await listCustomersByScope(db, {
      locationIds,
      leadStage: stage,
    });
    return c.json({ customers: rows });
  });

  app.get("/customers/:customerId", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    const customerId = c.req.param("customerId");

    const allowedIds = scope.isSuperAdmin
      ? (await db.select({ id: locations.id }).from(locations)).map((l) => l.id)
      : scope.allowedLocationIds;

    const detail = await getCustomerDetail(db, customerId, allowedIds);
    if (!detail) return c.json({ error: "Customer not found" }, 404);
    return c.json(detail);
  });

  app.post("/customers/:customerId/notes", zValidator("json", dealerNoteSchema), async (c) => {
    const deps = c.get("deps");
    const scope = c.get("scope");
    const session = c.get("session");
    const customerId = c.req.param("customerId");
    const body = c.req.valid("json");

    const allowedIds = scope.isSuperAdmin
      ? (await deps.db.select({ id: locations.id }).from(locations)).map((l) => l.id)
      : scope.allowedLocationIds;

    const detail = await getCustomerDetail(deps.db, customerId, allowedIds);
    if (!detail) return c.json({ error: "Customer not found" }, 404);

    const note = await addDealerNote(deps.db, {
      organizationId: detail.customer.organizationId,
      locationId: detail.customer.locationId,
      customerId: detail.customer.id,
      authorUserId: session.user.id,
      note: body.note,
    });

    if (deps.workflowDispatcher) {
      await deps.workflowDispatcher.send({
        name: "suri/dealer-note.added",
        data: { customerId: detail.customer.id, noteId: note.id },
      });
    } else {
      await runDealerNoteResummary(
        { db: deps.db, voiceRouter: deps.voiceRouter },
        detail.customer.id,
      );
    }

    return c.json({ note }, 201);
  });

  app.get("/enquiries", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    const requestedLocationId = c.req.query("locationId");

    if (requestedLocationId) {
      assertLocationAccess(scope, requestedLocationId);
      const rows = await db
        .select()
        .from(enquiries)
        .where(eq(enquiries.locationId, requestedLocationId))
        .orderBy(desc(enquiries.startAt));
      return c.json({ enquiries: rows });
    }

    if (scope.isSuperAdmin) {
      return c.json({
        enquiries: await db.select().from(enquiries).orderBy(desc(enquiries.startAt)),
      });
    }
    if (scope.allowedLocationIds.length === 0) {
      return c.json({ enquiries: [] });
    }
    const rows = await db
      .select()
      .from(enquiries)
      .where(inArray(enquiries.locationId, scope.allowedLocationIds))
      .orderBy(desc(enquiries.startAt));
    return c.json({ enquiries: rows });
  });

  app.post("/enquiries/bulk-cancel", zValidator("json", bulkCancelSchema), async (c) => {
    const deps = c.get("deps");
    const scope = c.get("scope");
    const body = c.req.valid("json");
    assertLocationAccess(scope, body.locationId);

    const result = await bulkCancelLocationAppointments(deps.db, {
      locationId: body.locationId,
      requestedDate: body.requestedDate,
      enquiryIds: body.enquiryIds,
      cancellationReason: body.cancellationReason,
    });

    const eventPayload = {
      locationId: body.locationId,
      enquiryIds: result.cancelledEnquiries.map((e) => e.id),
      followUpIds: result.createdFollowUps.map((f) => f.id),
    };

    if (eventPayload.enquiryIds.length > 0) {
      if (deps.workflowDispatcher) {
        await deps.workflowDispatcher.send({
          name: "suri/appointments.bulk-cancelled",
          data: eventPayload,
        });
      } else {
        await runBulkCancelFanOut({ db: deps.db, voiceRouter: deps.voiceRouter }, eventPayload);
      }
    }

    return c.json({
      cancelledCount: result.cancelledEnquiries.length,
      followUpsCreated: result.createdFollowUps.length,
      enquiries: result.cancelledEnquiries,
    });
  });

  app.get("/calls", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (scope.isSuperAdmin) {
      return c.json({ calls: await db.select().from(callLogs).orderBy(desc(callLogs.createdAt)) });
    }
    if (scope.allowedLocationIds.length === 0) return c.json({ calls: [] });
    const rows = await db
      .select()
      .from(callLogs)
      .where(inArray(callLogs.locationId, scope.allowedLocationIds))
      .orderBy(desc(callLogs.createdAt));
    return c.json({ calls: rows });
  });

  app.get("/follow-ups", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (scope.isSuperAdmin) {
      return c.json({
        followUps: await db.select().from(followUps).orderBy(desc(followUps.scheduledFor)),
      });
    }
    if (scope.allowedLocationIds.length === 0) return c.json({ followUps: [] });
    const rows = await db
      .select()
      .from(followUps)
      .where(inArray(followUps.locationId, scope.allowedLocationIds))
      .orderBy(desc(followUps.scheduledFor));
    return c.json({ followUps: rows });
  });

  app.post("/follow-ups/:id/dispatch", async (c) => {
    const deps = c.get("deps");
    const scope = c.get("scope");
    const id = c.req.param("id");
    const [fu] = await deps.db.select().from(followUps).where(eq(followUps.id, id)).limit(1);
    if (!fu) return c.json({ error: "Follow-up not found" }, 404);
    assertLocationAccess(scope, fu.locationId);

    const outcome = await processSingleFollowUp(
      { db: deps.db, voiceRouter: deps.voiceRouter },
      fu.id,
    );
    return c.json({ followUpId: fu.id, ...outcome });
  });

  app.get("/billing/subscription", async (c) => {
    const { db } = c.get("deps");
    const scope = c.get("scope");
    if (!scope.activeOrganizationId) {
      return c.json({ subscription: null });
    }
    const [row] = await db
      .select({ subscription: subscriptions, plan: plans })
      .from(subscriptions)
      .innerJoin(plans, eq(subscriptions.planId, plans.id))
      .where(eq(subscriptions.organizationId, scope.activeOrganizationId))
      .limit(1);
    return c.json(row ?? { subscription: null, plan: null });
  });

  app.post("/billing/checkout", zValidator("json", checkoutSchema), async (c) => {
    const { db, billingRegistry } = c.get("deps");
    const scope = c.get("scope");
    if (!scope.canManageBilling || !scope.activeOrganizationId) {
      throw new AuthError(403, "Billing management permissions required");
    }

    const body = c.req.valid("json");
    const [[org], [plan]] = await Promise.all([
      db
        .select()
        .from(organizations)
        .where(eq(organizations.id, scope.activeOrganizationId))
        .limit(1),
      db.select().from(plans).where(eq(plans.slug, body.planSlug)).limit(1),
    ]);

    if (!org || !plan) return c.json({ error: "Organization or plan not found" }, 404);

    const adapter = billingRegistry.selectForRegion(
      body.currency,
      body.provider as BillingProviderName | undefined,
    );
    const session = await adapter.createCheckoutSession({
      organizationId: org.id,
      organizationName: org.name,
      billingEmail: org.billingEmail ?? "billing@suri.ai",
      planSlug: plan.slug,
      planName: plan.name,
      amountInMinorUnits: body.currency === "INR" ? plan.priceInrPaise : plan.priceUsdCents,
      currency: body.currency,
      successUrl: body.successUrl,
      cancelUrl: body.cancelUrl,
    });
    return c.json(session);
  });

  return app;
}
