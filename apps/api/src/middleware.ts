import {
  AuthError,
  resolveLocationByApiKey,
  resolveTenantScope,
  type ResolvedLocationContext,
  type SuriAuth,
  type SuriSessionPayload,
  type TenantScope,
} from "@suri/auth";
import type { BillingAdapterRegistry, VoiceFailoverRouter } from "@suri/core";
import type { SuriDatabase } from "@suri/db";
import { buildVoiceError, VOICE_ERROR_CODES, type VoiceAction } from "@suri/shared";
import type { MiddlewareHandler } from "hono";

export interface WorkflowDispatcher {
  send: (event: { name: string; data: Record<string, unknown> }) => Promise<void>;
}

export interface ApiDeps {
  db: SuriDatabase;
  auth: SuriAuth;
  voiceRouter: VoiceFailoverRouter;
  billingRegistry: BillingAdapterRegistry;
  workflowDispatcher?: WorkflowDispatcher;
}

export interface AppEnv {
  Variables: {
    deps: ApiDeps;
    session: SuriSessionPayload;
    scope: TenantScope;
    locationCtx: ResolvedLocationContext;
  };
}

export function attachDeps(deps: ApiDeps): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("deps", deps);
    await next();
  };
}

export const requireSessionAndScope: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { auth, db } = c.get("deps");
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const headerOrgId = c.req.header("x-organization-id");
  const scope = await resolveTenantScope(db, {
    userId: session.user.id,
    userRole: session.user.role,
    organizationId: headerOrgId ?? session.session.activeOrganizationId ?? null,
  });

  c.set("session", session);
  c.set("scope", scope);
  await next();
};

export const requireSuperAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const scope = c.get("scope");
  if (!scope?.isSuperAdmin) {
    throw new AuthError(403, "Super-admin privileges required");
  }
  await next();
};

export function requireLocationApiKey(action: VoiceAction): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const { db } = c.get("deps");
    const rawKey = c.req.header("x-api-key");
    const resolved = await resolveLocationByApiKey(db, rawKey);
    if (!resolved) {
      return c.json(
        buildVoiceError({
          action,
          error_code: VOICE_ERROR_CODES.UNAUTHORIZED,
          message: "Invalid or missing x-api-key.",
          spoken_message: "",
        }),
        401,
      );
    }

    c.set("locationCtx", resolved);
    await next();
  };
}
