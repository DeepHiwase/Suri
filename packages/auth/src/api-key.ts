import { createHash, randomBytes } from "node:crypto";
import { dealerships, eq, locations, organizations, type SuriDatabase } from "@suri/db";

export interface GeneratedApiKey {
  rawKey: string;
  prefix: string;
  hash: string;
}

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey.trim()).digest("hex");
}

export function generateLocationApiKey(): GeneratedApiKey {
  const secretPart = randomBytes(24).toString("hex");
  const rawKey = `suri_live_${secretPart}`;
  const prefix = rawKey.slice(0, 16);
  const hash = hashApiKey(rawKey);
  return { rawKey, prefix, hash };
}

export interface ResolvedLocationContext {
  organization: typeof organizations.$inferSelect;
  dealership: typeof dealerships.$inferSelect;
  location: typeof locations.$inferSelect;
}

export async function resolveLocationByApiKey(
  db: SuriDatabase,
  rawKey: string | null | undefined,
): Promise<ResolvedLocationContext | null> {
  if (!rawKey || !rawKey.trim()) return null;
  const hash = hashApiKey(rawKey);

  const rows = await db
    .select({
      location: locations,
      dealership: dealerships,
      organization: organizations,
    })
    .from(locations)
    .innerJoin(dealerships, eq(locations.dealershipId, dealerships.id))
    .innerJoin(organizations, eq(locations.organizationId, organizations.id))
    .where(eq(locations.apiKeyHash, hash))
    .limit(1);

  const match = rows[0];
  if (!match) return null;
  if (!match.location.isActive || !match.dealership.isActive) return null;

  return match;
}
