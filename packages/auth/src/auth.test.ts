import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTestDb, type TestDbContext } from "@suri/db/testing";
import { dealerships, locations, memberAccess, members, organizations, users } from "@suri/db";
import { ROLES } from "@suri/shared";
import {
  assertDealershipAccess,
  assertLocationAccess,
  assertOrganizationAccess,
  assertSuperAdmin,
  createAuth,
  generateLocationApiKey,
  resolveLocationByApiKey,
  resolveTenantScope,
} from "./index";

let ctx: TestDbContext;

beforeAll(async () => {
  ctx = await createTestDb();
});

afterAll(async () => {
  await ctx.close();
});

describe("@suri/auth Better Auth & 3-level RBAC", () => {
  test("signs up user, signs in, and resolves bearer session via Better Auth", async () => {
    const auth = createAuth(ctx.db, {
      secret: "test-secret-0123456789abcdef0123456789abcdef",
      baseURL: "http://localhost:3001",
    });

    const signUpRes = await auth.api.signUpEmail({
      body: {
        name: "Deep Owner",
        email: "owner@patni.in",
        password: "Password123!",
      },
    });
    expect(signUpRes.user.email).toBe("owner@patni.in");
    expect(signUpRes.token).toBeTruthy();

    const sessionFromBearer = await auth.api.getSession({
      headers: new Headers({
        authorization: `Bearer ${signUpRes.token}`,
      }),
    });
    expect(sessionFromBearer?.user.email).toBe("owner@patni.in");
  });

  test("enforces 3-level RBAC isolation across org, dealership, and location", async () => {
    const [patniOrg] = await ctx.db
      .insert(organizations)
      .values({ name: "Patni Group", slug: "patni-rbac" })
      .returning();
    const [otherOrg] = await ctx.db
      .insert(organizations)
      .values({ name: "Other Motors", slug: "other-motors" })
      .returning();

    const [skoda, hyundai] = await ctx.db
      .insert(dealerships)
      .values([
        { organizationId: patniOrg!.id, name: "Patni Skoda", brand: "Skoda", slug: "skoda" },
        { organizationId: patniOrg!.id, name: "Patni Hyundai", brand: "Hyundai", slug: "hyundai" },
      ])
      .returning();

    const keyNgp = generateLocationApiKey();
    const keyAmr = generateLocationApiKey();
    const keyHyu = generateLocationApiKey();

    const [ngp, amr, hyuNgp] = await ctx.db
      .insert(locations)
      .values([
        {
          organizationId: patniOrg!.id,
          dealershipId: skoda!.id,
          name: "Skoda Nagpur",
          slug: "nagpur",
          city: "Nagpur",
          apiKeyHash: keyNgp.hash,
          apiKeyPrefix: keyNgp.prefix,
        },
        {
          organizationId: patniOrg!.id,
          dealershipId: skoda!.id,
          name: "Skoda Amravati",
          slug: "amravati",
          city: "Amravati",
          apiKeyHash: keyAmr.hash,
          apiKeyPrefix: keyAmr.prefix,
        },
        {
          organizationId: patniOrg!.id,
          dealershipId: hyundai!.id,
          name: "Hyundai Nagpur",
          slug: "hyu-nagpur",
          city: "Nagpur",
          apiKeyHash: keyHyu.hash,
          apiKeyPrefix: keyHyu.prefix,
        },
      ])
      .returning();

    // Verify API key lookup
    const resolvedLoc = await resolveLocationByApiKey(ctx.db, keyNgp.rawKey);
    expect(resolvedLoc?.location.id).toBe(ngp!.id);
    expect(resolvedLoc?.dealership.id).toBe(skoda!.id);
    expect(await resolveLocationByApiKey(ctx.db, "suri_live_wrong")).toBeNull();

    const [skodaAdminUser, ngpStaffUser, superUser] = await ctx.db
      .insert(users)
      .values([
        { name: "Skoda Admin", email: "skoda.admin@patni.in", role: "user" },
        { name: "Nagpur Staff", email: "ngp.staff@patni.in", role: "user" },
        { name: "Suri Super", email: "root@suri.ai", role: ROLES.SUPER_ADMIN },
      ])
      .returning();

    const [skodaMember, ngpMember] = await ctx.db
      .insert(members)
      .values([
        { organizationId: patniOrg!.id, userId: skodaAdminUser!.id, role: "member" },
        { organizationId: patniOrg!.id, userId: ngpStaffUser!.id, role: "member" },
      ])
      .returning();

    await ctx.db.insert(memberAccess).values([
      {
        memberId: skodaMember!.id,
        organizationId: patniOrg!.id,
        dealershipId: skoda!.id,
        role: ROLES.DEALERSHIP_ADMIN,
      },
      {
        memberId: ngpMember!.id,
        organizationId: patniOrg!.id,
        dealershipId: skoda!.id,
        locationId: ngp!.id,
        role: ROLES.LOCATION_STAFF,
      },
    ]);

    // Dealership admin sees both Skoda locations, NOT Hyundai or Other Org
    const skodaScope = await resolveTenantScope(ctx.db, {
      userId: skodaAdminUser!.id,
      organizationId: patniOrg!.id,
    });
    expect(skodaScope.allowedLocationIds).toContain(ngp!.id);
    expect(skodaScope.allowedLocationIds).toContain(amr!.id);
    expect(skodaScope.allowedLocationIds).not.toContain(hyuNgp!.id);
    expect(skodaScope.canEditCatalog).toBe(true);
    expect(skodaScope.canManageBilling).toBe(false);
    expect(() => assertOrganizationAccess(skodaScope, otherOrg!.id)).toThrow();
    expect(() => assertDealershipAccess(skodaScope, hyundai!.id)).toThrow();
    expect(() => assertLocationAccess(skodaScope, amr!.id)).not.toThrow();

    // Location staff sees ONLY Nagpur, NOT Amravati
    const staffScope = await resolveTenantScope(ctx.db, {
      userId: ngpStaffUser!.id,
      organizationId: patniOrg!.id,
    });
    expect(staffScope.allowedLocationIds).toEqual([ngp!.id]);
    expect(staffScope.canEditCatalog).toBe(false);
    expect(() => assertLocationAccess(staffScope, ngp!.id)).not.toThrow();
    expect(() => assertLocationAccess(staffScope, amr!.id)).toThrow();
    expect(() => assertSuperAdmin(staffScope)).toThrow();

    // Super admin has full platform access
    const superScope = await resolveTenantScope(ctx.db, {
      userId: superUser!.id,
      userRole: ROLES.SUPER_ADMIN,
    });
    expect(() => assertSuperAdmin(superScope)).not.toThrow();
    expect(() => assertOrganizationAccess(superScope, otherOrg!.id)).not.toThrow();
  });
});
