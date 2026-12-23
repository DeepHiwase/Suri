import { zValidator } from "@hono/zod-validator";
import { assignPhoneNumberToLocation, createOrganizationWithSubscription } from "@suri/core";
import {
  alerts,
  desc,
  eq,
  locations,
  organizations,
  phoneNumbers,
  plans,
  platformSettings,
  providerHealthLogs,
  subscriptions,
} from "@suri/db";
import { Hono } from "hono";
import { z } from "zod";
import { requireSessionAndScope, requireSuperAdmin, type AppEnv } from "../middleware";

const createOrgSchema = z.object({
  name: z.string().min(1),
  slug: z.string().optional(),
  billingEmail: z.string().email(),
  planSlug: z.string().optional(),
  billingProvider: z.enum(["razorpay", "stripe", "polar", "dodo"]).optional(),
});

const createPlanSchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1),
  monthlyMinutes: z.number().int().positive(),
  maxLocations: z.number().int().positive(),
  priceInrPaise: z.number().int().nonnegative(),
  priceUsdCents: z.number().int().nonnegative(),
  features: z.array(z.string()).optional(),
});

const assignPhoneSchema = z.object({
  e164Number: z.string().min(7),
  telephonyProvider: z.enum(["sarvam", "exotel", "twilio", "google"]).default("sarvam"),
  locationId: z.string().uuid(),
});

const updateSettingsSchema = z.object({
  maintenanceMode: z.boolean().optional(),
  maintenanceMessage: z.string().nullable().optional(),
  defaultTrialMinutes: z.number().int().positive().optional(),
  defaultVoiceProvider: z.enum(["sarvam", "elevenlabs"]).optional(),
  lowQuotaAlertPercent: z.number().int().min(1).max(100).optional(),
});

export function createAdminRoutes() {
  const app = new Hono<AppEnv>();
  app.use("*", requireSessionAndScope, requireSuperAdmin);

  app.get("/organizations", async (c) => {
    const { db } = c.get("deps");
    const orgs = await db.select().from(organizations).orderBy(desc(organizations.createdAt));
    const subs = await db.select().from(subscriptions);
    const subMap = new Map(subs.map((s) => [s.organizationId, s]));
    return c.json({
      organizations: orgs.map((o) => ({ ...o, subscription: subMap.get(o.id) ?? null })),
    });
  });

  app.post("/organizations", zValidator("json", createOrgSchema), async (c) => {
    const { db } = c.get("deps");
    const body = c.req.valid("json");
    const created = await createOrganizationWithSubscription(db, body);
    return c.json(created, 201);
  });

  app.get("/plans", async (c) => {
    const { db } = c.get("deps");
    return c.json({ plans: await db.select().from(plans) });
  });

  app.post("/plans", zValidator("json", createPlanSchema), async (c) => {
    const { db } = c.get("deps");
    const body = c.req.valid("json");
    const [plan] = await db.insert(plans).values(body).returning();
    return c.json({ plan }, 201);
  });

  app.get("/phone-numbers", async (c) => {
    const { db } = c.get("deps");
    return c.json({ phoneNumbers: await db.select().from(phoneNumbers) });
  });

  app.post("/phone-numbers/assign", zValidator("json", assignPhoneSchema), async (c) => {
    const { db } = c.get("deps");
    const body = c.req.valid("json");
    const [loc] = await db
      .select()
      .from(locations)
      .where(eq(locations.id, body.locationId))
      .limit(1);
    if (!loc) return c.json({ error: "Location not found" }, 404);

    const assigned = await assignPhoneNumberToLocation(db, {
      e164Number: body.e164Number,
      telephonyProvider: body.telephonyProvider,
      organizationId: loc.organizationId,
      locationId: loc.id,
    });
    return c.json({ phoneNumber: assigned }, 201);
  });

  app.get("/provider-health", async (c) => {
    const { db } = c.get("deps");
    const logs = await db
      .select()
      .from(providerHealthLogs)
      .orderBy(desc(providerHealthLogs.createdAt))
      .limit(100);
    return c.json({ logs });
  });

  app.get("/alerts", async (c) => {
    const { db } = c.get("deps");
    const rows = await db.select().from(alerts).orderBy(desc(alerts.createdAt)).limit(100);
    return c.json({ alerts: rows });
  });

  app.get("/platform-settings", async (c) => {
    const { db } = c.get("deps");
    const [row] = await db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.singletonKey, "default"))
      .limit(1);
    return c.json({ settings: row ?? null });
  });

  app.patch("/platform-settings", zValidator("json", updateSettingsSchema), async (c) => {
    const { db } = c.get("deps");
    const body = c.req.valid("json");
    const [existing] = await db
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.singletonKey, "default"))
      .limit(1);

    if (existing) {
      const [updated] = await db
        .update(platformSettings)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(platformSettings.id, existing.id))
        .returning();
      return c.json({ settings: updated });
    }

    const [created] = await db
      .insert(platformSettings)
      .values({ singletonKey: "default", ...body })
      .returning();
    return c.json({ settings: created });
  });

  return app;
}
