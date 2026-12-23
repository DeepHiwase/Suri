import { createAuth } from "@suri/auth";
import { createDefaultBillingRegistry, createDefaultVoiceRouter } from "@suri/core";
import { getDb } from "@suri/db";
import { inngest } from "@suri/workflows";
import { createApp } from "./app";

const db = getDb();
const auth = createAuth(db);
const voiceRouter = createDefaultVoiceRouter();
const billingRegistry = createDefaultBillingRegistry();

const workflowDispatcher = process.env.INNGEST_EVENT_KEY
  ? {
      send: async (event: { name: string; data: Record<string, unknown> }) => {
        await inngest.send(event as Parameters<typeof inngest.send>[0]);
      },
    }
  : undefined;

const app = createApp({
  db,
  auth,
  voiceRouter,
  billingRegistry,
  workflowDispatcher,
});

const port = Number(process.env.PORT ?? 3001);

export { app };

export default {
  port,
  fetch: app.fetch,
};
