import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, bearer, organization } from "better-auth/plugins";
import { adminAc, defaultRoles } from "better-auth/plugins/admin/access";
import {
  accounts,
  invitations,
  members,
  organizations,
  sessions,
  users,
  verifications,
  type SuriDatabase,
} from "@suri/db";

export interface CreateAuthOptions {
  secret?: string;
  baseURL?: string;
  trustedOrigins?: string[];
}

export interface SuriSessionPayload {
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
    token: string;
    activeOrganizationId?: string | null;
    impersonatedBy?: string | null;
  };
  user: {
    id: string;
    name: string;
    email: string;
    role?: string | null;
    banned?: boolean | null;
  };
}

export interface SuriAuth {
  handler: (request: Request) => Promise<Response>;
  api: {
    getSession: (opts: { headers: Headers }) => Promise<SuriSessionPayload | null>;
    signUpEmail: (opts: {
      body: { name: string; email: string; password: string };
      headers?: Headers;
    }) => Promise<{ user: { id: string; email: string; name: string }; token: string | null }>;
    signInEmail: (opts: {
      body: { email: string; password: string };
      headers?: Headers;
    }) => Promise<{ user: { id: string; email: string; name: string }; token: string | null }>;
  };
}

export function createAuth(db: SuriDatabase, options: CreateAuthOptions = {}): SuriAuth {
  const secret =
    options.secret ??
    process.env.BETTER_AUTH_SECRET ??
    "suri-dev-secret-change-in-production-at-least-32-chars";
  const baseURL = options.baseURL ?? process.env.BETTER_AUTH_URL ?? "http://localhost:3001";
  const trustedOrigins = options.trustedOrigins ?? [
    process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
    baseURL,
  ];

  const instance = betterAuth({
    secret,
    baseURL,
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
        organization: organizations,
        member: members,
        invitation: invitations,
      },
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
    },
    advanced: {
      database: {
        generateId: () => crypto.randomUUID(),
      },
    },
    plugins: [
      admin({
        defaultRole: "user",
        adminRoles: ["super_admin"],
        roles: {
          ...defaultRoles,
          super_admin: adminAc,
        },
      }),
      organization({
        allowUserToCreateOrganization: true,
      }),
      bearer(),
    ],
  });

  return instance as unknown as SuriAuth;
}
