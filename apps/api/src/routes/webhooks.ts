import { resolveLocationByApiKey } from "@suri/auth";
import { processBillingWebhookEvent } from "@suri/core";
import { enquiries, eq, locations, voiceAgentBindings } from "@suri/db";
import {
  BILLING_PROVIDERS,
  VOICE_PROVIDERS,
  type BillingProviderName,
  type VoiceProviderName,
} from "@suri/shared";
import { runPostCallIntelligence } from "@suri/workflows";
import { Hono } from "hono";
import type { AppEnv } from "../middleware";

export function createWebhookRoutes() {
  const app = new Hono<AppEnv>();

  app.post("/voice/:provider", async (c) => {
    const providerParam = c.req.param("provider") as VoiceProviderName;
    if (!VOICE_PROVIDERS.includes(providerParam)) {
      return c.json({ error: "Unsupported voice provider" }, 400);
    }

    const deps = c.get("deps");
    const adapter = deps.voiceRouter.getAdapter(providerParam);
    const rawBody = await c.req.text();

    if (!adapter.verifyWebhookSignature(c.req.raw.headers, rawBody)) {
      return c.json({ error: "Invalid webhook signature" }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    let normalized;
    try {
      normalized = adapter.normalizeCallEndEvent(payload);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Invalid payload" }, 400);
    }

    // Resolve location via explicit locationId, x-api-key header, or metadata locationApiKey
    let locationId = normalized.locationId;
    if (!locationId) {
      const apiKey = c.req.header("x-api-key") ?? normalized.locationApiKey;
      if (apiKey) {
        const resolved = await resolveLocationByApiKey(deps.db, apiKey);
        locationId = resolved?.location.id;
      }
    }
    if (!locationId) {
      const p = payload as Record<string, unknown>;
      const agentId = typeof p.agent_id === "string" ? p.agent_id : undefined;
      if (agentId) {
        const [binding] = await deps.db
          .select()
          .from(voiceAgentBindings)
          .where(eq(voiceAgentBindings.primaryAgentId, agentId))
          .limit(1);
        locationId = binding?.locationId;
      }
    }

    if (!locationId) {
      return c.json({ error: "Unable to resolve location for call webhook" }, 400);
    }

    const eventData = {
      provider: normalized.provider,
      providerCallId: normalized.providerCallId,
      locationId,
      customerPhone: normalized.customerPhone,
      customerName: normalized.customerName,
      callType: normalized.callType,
      durationSeconds: normalized.durationSeconds,
      rawTranscript: normalized.rawTranscript,
      metadata: normalized.metadata,
    };

    if (deps.workflowDispatcher) {
      await deps.workflowDispatcher.send({ name: "suri/call.ended", data: eventData });
      return c.json({ accepted: true, queued: true });
    }

    const outcome = await runPostCallIntelligence(
      { db: deps.db, voiceRouter: deps.voiceRouter },
      eventData,
    );
    return c.json({ accepted: true, ...outcome });
  });

  app.post("/billing/:provider", async (c) => {
    const providerParam = c.req.param("provider") as BillingProviderName;
    if (!BILLING_PROVIDERS.includes(providerParam)) {
      return c.json({ error: "Unsupported billing provider" }, 400);
    }

    const deps = c.get("deps");
    const adapter = deps.billingRegistry.getAdapter(providerParam);
    const rawBody = await c.req.text();

    if (!adapter.verifyWebhook(c.req.raw.headers, rawBody)) {
      return c.json({ error: "Invalid billing webhook signature" }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const normalized = adapter.normalizeSubscriptionEvent(payload);
    const outcome = await processBillingWebhookEvent(deps.db, normalized);
    return c.json({ received: true, ...outcome });
  });

  app.post("/calendar/google", async (c) => {
    const channelId = c.req.header("x-goog-channel-id");
    const resourceState = c.req.header("x-goog-resource-state");
    if (!channelId) {
      return c.json({ error: "Missing x-goog-channel-id" }, 400);
    }

    const { db } = c.get("deps");
    const [loc] = await db
      .select()
      .from(locations)
      .where(eq(locations.calendarWatchChannelId, channelId))
      .limit(1);

    if (!loc) {
      return c.json({ ignored: true }, 200);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      external_event_id?: string;
      status?: string;
    };

    if (body.external_event_id && body.status === "cancelled") {
      await db
        .update(enquiries)
        .set({
          status: "cancelled",
          cancellationReason: "google_calendar_sync",
          updatedAt: new Date(),
        })
        .where(eq(enquiries.externalCalendarEventId, body.external_event_id));
    }

    return c.json({
      synced: true,
      locationId: loc.id,
      resourceState: resourceState ?? "exists",
    });
  });

  return app;
}
