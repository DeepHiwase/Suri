import { AuthError } from "@suri/auth";
import { createWorkflowFunctions, inngest } from "@suri/workflows";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "inngest/hono";
import { attachDeps, type ApiDeps, type AppEnv } from "./middleware";
import { createAdminRoutes } from "./routes/admin";
import { createTenantRoutes } from "./routes/tenant";
import { createVoiceToolRoutes } from "./routes/tools";
import { createWebhookRoutes } from "./routes/webhooks";

export function createApp(deps: ApiDeps) {
  const app = new Hono<AppEnv>();

  app.use(
    "*",
    cors({
      origin: (origin) => origin || "*",
      allowHeaders: ["Content-Type", "Authorization", "x-api-key", "x-organization-id"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      credentials: true,
    }),
  );

  app.use("*", attachDeps(deps));

  app.onError((err, c) => {
    if (err instanceof AuthError) {
      return c.json({ error: err.message }, err.statusCode);
    }
    console.error("[Suri API Error]", err);
    return c.json({ error: "Internal server error" }, 500);
  });

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      service: "suri-api",
      timestamp: new Date().toISOString(),
    });
  });

  // Better Auth (Web Cookies + Mobile Bearer + Org + Admin)
  app.on(["GET", "POST"], "/api/auth/*", (c) => {
    return deps.auth.handler(c.req.raw);
  });

  // Inngest Durable Workflows Serve Handler
  const inngestHandler = serve({
    client: inngest,
    functions: createWorkflowFunctions({ db: deps.db, voiceRouter: deps.voiceRouter }),
  });
  app.on(["GET", "POST", "PUT"], "/api/inngest", (c) => inngestHandler(c));

  // Real-Time Voice Tool Endpoints (x-api-key authenticated)
  app.route("/api/v1/tools", createVoiceToolRoutes());

  // Inbound Provider Webhooks (Voice, Billing, Calendar)
  app.route("/api/v1/webhooks", createWebhookRoutes());

  // Super-Admin Console APIs
  app.route("/api/v1/admin", createAdminRoutes());

  // Dealership / Organization Cockpit APIs
  app.route("/api/v1", createTenantRoutes());

  return app;
}
