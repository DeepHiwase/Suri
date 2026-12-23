import {
  and,
  dealerships,
  eq,
  inArray,
  locations,
  memberAccess,
  members,
  type SuriDatabase,
} from "@suri/db";
import { ROLES, type SuriRole } from "@suri/shared";

export class AuthError extends Error {
  constructor(
    public readonly statusCode: 401 | 403,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export interface TenantScope {
  userId: string;
  isSuperAdmin: boolean;
  activeOrganizationId: string | null;
  highestRole: SuriRole | null;
  orgWideAccess: boolean;
  allowedDealershipIds: string[];
  allowedLocationIds: string[];
  canManageBilling: boolean;
  canManageTeam: boolean;
  canEditCatalog: boolean;
  canManageAppointments: boolean;
}

const ROLE_WEIGHT: Record<SuriRole, number> = {
  [ROLES.SUPER_ADMIN]: 100,
  [ROLES.ORG_OWNER]: 80,
  [ROLES.ORG_ADMIN]: 70,
  [ROLES.DEALERSHIP_ADMIN]: 50,
  [ROLES.LOCATION_MANAGER]: 30,
  [ROLES.LOCATION_STAFF]: 10,
};

function mapBetterAuthMemberRole(role: string): SuriRole {
  if (role === "owner" || role === ROLES.ORG_OWNER) return ROLES.ORG_OWNER;
  if (role === "admin" || role === ROLES.ORG_ADMIN) return ROLES.ORG_ADMIN;
  if (role === ROLES.DEALERSHIP_ADMIN) return ROLES.DEALERSHIP_ADMIN;
  if (role === ROLES.LOCATION_MANAGER) return ROLES.LOCATION_MANAGER;
  return ROLES.LOCATION_STAFF;
}

function pickHigherRole(a: SuriRole | null, b: SuriRole): SuriRole {
  if (!a) return b;
  return ROLE_WEIGHT[b] > ROLE_WEIGHT[a] ? b : a;
}

export async function resolveTenantScope(
  db: SuriDatabase,
  params: {
    userId: string;
    userRole?: string | null;
    organizationId?: string | null;
  },
): Promise<TenantScope> {
  if (params.userRole === ROLES.SUPER_ADMIN) {
    return {
      userId: params.userId,
      isSuperAdmin: true,
      activeOrganizationId: params.organizationId ?? null,
      highestRole: ROLES.SUPER_ADMIN,
      orgWideAccess: true,
      allowedDealershipIds: [],
      allowedLocationIds: [],
      canManageBilling: true,
      canManageTeam: true,
      canEditCatalog: true,
      canManageAppointments: true,
    };
  }

  const membershipQuery = params.organizationId
    ? and(eq(members.userId, params.userId), eq(members.organizationId, params.organizationId))
    : eq(members.userId, params.userId);

  const memberRows = await db.select().from(members).where(membershipQuery).limit(1);
  const membership = memberRows[0];

  if (!membership) {
    return {
      userId: params.userId,
      isSuperAdmin: false,
      activeOrganizationId: params.organizationId ?? null,
      highestRole: null,
      orgWideAccess: false,
      allowedDealershipIds: [],
      allowedLocationIds: [],
      canManageBilling: false,
      canManageTeam: false,
      canEditCatalog: false,
      canManageAppointments: false,
    };
  }

  const orgId = membership.organizationId;
  const accessRows = await db
    .select()
    .from(memberAccess)
    .where(and(eq(memberAccess.memberId, membership.id), eq(memberAccess.isActive, true)));

  let highestRole: SuriRole | null = null;
  let orgWideAccess = false;
  const directDealershipIds = new Set<string>();
  const directLocationIds = new Set<string>();

  if (accessRows.length === 0) {
    // Fallback to Better Auth member role when granular member_access rows aren't present
    const mapped = mapBetterAuthMemberRole(membership.role);
    highestRole = mapped;
    if (mapped === ROLES.ORG_OWNER || mapped === ROLES.ORG_ADMIN) {
      orgWideAccess = true;
    }
  } else {
    for (const row of accessRows) {
      const role = mapBetterAuthMemberRole(row.role);
      highestRole = pickHigherRole(highestRole, role);
      if (role === ROLES.ORG_OWNER || role === ROLES.ORG_ADMIN) {
        orgWideAccess = true;
      }
      if (row.locationId) {
        directLocationIds.add(row.locationId);
      } else if (row.dealershipId) {
        // Dealership-level grant applies to all locations under this dealership
        directDealershipIds.add(row.dealershipId);
      }
    }
  }

  let allowedDealershipIds: string[] = [];
  let allowedLocationIds: string[] = [];

  if (orgWideAccess) {
    const [orgDealerships, orgLocations] = await Promise.all([
      db
        .select({ id: dealerships.id })
        .from(dealerships)
        .where(eq(dealerships.organizationId, orgId)),
      db.select({ id: locations.id }).from(locations).where(eq(locations.organizationId, orgId)),
    ]);
    allowedDealershipIds = orgDealerships.map((d) => d.id);
    allowedLocationIds = orgLocations.map((l) => l.id);
  } else {
    const locSet = new Set<string>(directLocationIds);
    const dealSet = new Set<string>(directDealershipIds);

    if (directDealershipIds.size > 0) {
      const brandLocations = await db
        .select({ id: locations.id })
        .from(locations)
        .where(
          and(
            eq(locations.organizationId, orgId),
            inArray(locations.dealershipId, Array.from(directDealershipIds)),
          ),
        );
      for (const loc of brandLocations) {
        locSet.add(loc.id);
      }
    }

    // Ensure location-scoped users also know their parent dealership IDs for read filters
    if (directLocationIds.size > 0) {
      const locParents = await db
        .select({ dealershipId: locations.dealershipId })
        .from(locations)
        .where(inArray(locations.id, Array.from(directLocationIds)));
      for (const lp of locParents) {
        dealSet.add(lp.dealershipId);
      }
    }

    allowedDealershipIds = Array.from(dealSet);
    allowedLocationIds = Array.from(locSet);
  }

  const canManageBilling = highestRole === ROLES.ORG_OWNER || highestRole === ROLES.ORG_ADMIN;
  const canManageTeam =
    highestRole === ROLES.ORG_OWNER ||
    highestRole === ROLES.ORG_ADMIN ||
    highestRole === ROLES.DEALERSHIP_ADMIN;
  const canEditCatalog =
    highestRole === ROLES.ORG_OWNER ||
    highestRole === ROLES.ORG_ADMIN ||
    highestRole === ROLES.DEALERSHIP_ADMIN ||
    highestRole === ROLES.LOCATION_MANAGER;
  const canManageAppointments = highestRole !== null;

  return {
    userId: params.userId,
    isSuperAdmin: false,
    activeOrganizationId: orgId,
    highestRole,
    orgWideAccess,
    allowedDealershipIds,
    allowedLocationIds,
    canManageBilling,
    canManageTeam,
    canEditCatalog,
    canManageAppointments,
  };
}

export function assertSuperAdmin(scope: TenantScope): void {
  if (!scope.isSuperAdmin) {
    throw new AuthError(403, "Super-admin privileges required");
  }
}

export function assertOrganizationAccess(scope: TenantScope, organizationId: string): void {
  if (scope.isSuperAdmin) return;
  if (!scope.activeOrganizationId || scope.activeOrganizationId !== organizationId) {
    throw new AuthError(403, "Organization access denied");
  }
}

export function assertDealershipAccess(scope: TenantScope, dealershipId: string): void {
  if (scope.isSuperAdmin) return;
  if (!scope.allowedDealershipIds.includes(dealershipId)) {
    throw new AuthError(403, "Dealership access denied");
  }
}

export function assertLocationAccess(scope: TenantScope, locationId: string): void {
  if (scope.isSuperAdmin) return;
  if (!scope.allowedLocationIds.includes(locationId)) {
    throw new AuthError(403, "Location access denied");
  }
}
