import { createHash } from "node:crypto";
import { generateLocationApiKey } from "@suri/auth";
import {
  and,
  carModels,
  dealerships,
  eq,
  locationCarOverrides,
  locations,
  organizations,
  phoneNumbers,
  plans,
  subscriptions,
  voiceAgentBindings,
  type CarVariant,
  type SuriDatabase,
} from "@suri/db";
import type { BillingProviderName, VoiceProviderName } from "@suri/shared";

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export async function createOrganizationWithSubscription(
  db: SuriDatabase,
  input: {
    name: string;
    slug?: string;
    billingEmail: string;
    planSlug?: string;
    billingProvider?: BillingProviderName;
  },
) {
  const slug = input.slug
    ? toSlug(input.slug)
    : `${toSlug(input.name)}-${crypto.randomUUID().slice(0, 6)}`;

  const [org] = await db
    .insert(organizations)
    .values({
      name: input.name,
      slug,
      billingEmail: input.billingEmail,
    })
    .returning();

  const planSlug = input.planSlug ?? "starter";
  const [plan] = await db.select().from(plans).where(eq(plans.slug, planSlug)).limit(1);

  let subscription = null;
  if (plan) {
    const now = new Date();
    const periodEnd = new Date(now.getTime() + 30 * 24 * 60 * 60_000);
    const [sub] = await db
      .insert(subscriptions)
      .values({
        organizationId: org!.id,
        planId: plan.id,
        provider: input.billingProvider ?? "razorpay",
        status: "trialing",
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
      })
      .returning();
    subscription = sub ?? null;
  }

  return { organization: org!, subscription };
}

export async function createDealership(
  db: SuriDatabase,
  input: {
    organizationId: string;
    name: string;
    brand: string;
    slug?: string;
    systemPromptBase?: string;
  },
) {
  const slug = input.slug ? toSlug(input.slug) : toSlug(input.name);
  const [dealership] = await db
    .insert(dealerships)
    .values({
      organizationId: input.organizationId,
      name: input.name,
      brand: input.brand,
      slug,
      systemPromptBase: input.systemPromptBase,
    })
    .returning();
  return dealership!;
}

export async function createLocation(
  db: SuriDatabase,
  input: {
    organizationId: string;
    dealershipId: string;
    name: string;
    city: string;
    slug?: string;
    address?: string;
    phone?: string;
    timezone?: string;
    openTime?: string;
    closeTime?: string;
    slotDurationMin?: number;
    bufferMin?: number;
    primaryProvider?: VoiceProviderName;
    primaryAgentId?: string;
    fallbackProvider?: VoiceProviderName;
    fallbackAgentId?: string;
  },
) {
  const key = generateLocationApiKey();
  const slug = input.slug ? toSlug(input.slug) : toSlug(`${input.city}-${input.name}`);

  const [location] = await db
    .insert(locations)
    .values({
      organizationId: input.organizationId,
      dealershipId: input.dealershipId,
      name: input.name,
      slug,
      city: input.city,
      address: input.address,
      phone: input.phone,
      timezone: input.timezone ?? "Asia/Kolkata",
      openTime: input.openTime ?? "10:00",
      closeTime: input.closeTime ?? "18:00",
      slotDurationMin: input.slotDurationMin ?? 45,
      bufferMin: input.bufferMin ?? 15,
      apiKeyHash: key.hash,
      apiKeyPrefix: key.prefix,
    })
    .returning();

  const [binding] = await db
    .insert(voiceAgentBindings)
    .values({
      locationId: location!.id,
      primaryProvider: input.primaryProvider ?? "sarvam",
      primaryAgentId: input.primaryAgentId ?? `agent_${location!.id.slice(0, 8)}`,
      fallbackProvider: input.fallbackProvider ?? "elevenlabs",
      fallbackAgentId: input.fallbackAgentId ?? null,
    })
    .returning();

  return {
    location: location!,
    voiceBinding: binding!,
    rawApiKey: key.rawKey,
  };
}

export async function upsertCarModel(
  db: SuriDatabase,
  input: {
    organizationId: string;
    dealershipId: string;
    name: string;
    priceRange: string;
    monthlyOffer?: string;
    waitingPeriod?: string;
    specsSummary?: string;
    variants?: CarVariant[];
    isTestDriveAvailable?: boolean;
  },
) {
  const slug = toSlug(input.name);
  const existing = await db
    .select()
    .from(carModels)
    .where(and(eq(carModels.dealershipId, input.dealershipId), eq(carModels.slug, slug)))
    .limit(1);

  if (existing[0]) {
    const [updated] = await db
      .update(carModels)
      .set({
        name: input.name,
        priceRange: input.priceRange,
        monthlyOffer: input.monthlyOffer ?? existing[0].monthlyOffer,
        waitingPeriod: input.waitingPeriod ?? existing[0].waitingPeriod,
        specsSummary: input.specsSummary ?? existing[0].specsSummary,
        variants: input.variants ?? existing[0].variants,
        isTestDriveAvailable: input.isTestDriveAvailable ?? existing[0].isTestDriveAvailable,
        updatedAt: new Date(),
      })
      .where(eq(carModels.id, existing[0].id))
      .returning();
    return updated!;
  }

  const [created] = await db
    .insert(carModels)
    .values({
      organizationId: input.organizationId,
      dealershipId: input.dealershipId,
      name: input.name,
      slug,
      priceRange: input.priceRange,
      monthlyOffer: input.monthlyOffer,
      waitingPeriod: input.waitingPeriod,
      specsSummary: input.specsSummary,
      variants: input.variants ?? [],
      isTestDriveAvailable: input.isTestDriveAvailable ?? true,
    })
    .returning();
  return created!;
}

export async function upsertLocationCarOverride(
  db: SuriDatabase,
  input: {
    locationId: string;
    carModelId: string;
    localOffer?: string;
    inStock?: boolean;
    testDriveAvailable?: boolean;
    customNotes?: string;
  },
) {
  const existing = await db
    .select()
    .from(locationCarOverrides)
    .where(
      and(
        eq(locationCarOverrides.locationId, input.locationId),
        eq(locationCarOverrides.carModelId, input.carModelId),
      ),
    )
    .limit(1);

  if (existing[0]) {
    const [updated] = await db
      .update(locationCarOverrides)
      .set({
        localOffer: input.localOffer ?? existing[0].localOffer,
        inStock: input.inStock ?? existing[0].inStock,
        testDriveAvailable: input.testDriveAvailable ?? existing[0].testDriveAvailable,
        customNotes: input.customNotes ?? existing[0].customNotes,
        updatedAt: new Date(),
      })
      .where(eq(locationCarOverrides.id, existing[0].id))
      .returning();
    return updated!;
  }

  const [created] = await db
    .insert(locationCarOverrides)
    .values({
      locationId: input.locationId,
      carModelId: input.carModelId,
      localOffer: input.localOffer,
      inStock: input.inStock ?? true,
      testDriveAvailable: input.testDriveAvailable,
      customNotes: input.customNotes,
    })
    .returning();
  return created!;
}

export async function assignPhoneNumberToLocation(
  db: SuriDatabase,
  input: {
    e164Number: string;
    telephonyProvider: string;
    organizationId: string;
    locationId: string;
  },
) {
  const existing = await db
    .select()
    .from(phoneNumbers)
    .where(eq(phoneNumbers.e164Number, input.e164Number))
    .limit(1);

  if (existing[0]) {
    const [updated] = await db
      .update(phoneNumbers)
      .set({
        telephonyProvider: input.telephonyProvider,
        status: "ASSIGNED",
        organizationId: input.organizationId,
        locationId: input.locationId,
        assignedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(phoneNumbers.id, existing[0].id))
      .returning();
    return updated!;
  }

  const [created] = await db
    .insert(phoneNumbers)
    .values({
      e164Number: input.e164Number,
      telephonyProvider: input.telephonyProvider,
      status: "ASSIGNED",
      organizationId: input.organizationId,
      locationId: input.locationId,
      assignedAt: new Date(),
    })
    .returning();
  return created!;
}

export async function compileLocationSystemPrompt(db: SuriDatabase, locationId: string) {
  const [locRow] = await db
    .select({
      location: locations,
      dealership: dealerships,
    })
    .from(locations)
    .innerJoin(dealerships, eq(locations.dealershipId, dealerships.id))
    .where(eq(locations.id, locationId))
    .limit(1);

  if (!locRow) {
    throw new Error(`Location ${locationId} not found`);
  }

  const models = await db
    .select()
    .from(carModels)
    .where(and(eq(carModels.dealershipId, locRow.dealership.id), eq(carModels.isActive, true)));

  const overrides = await db
    .select()
    .from(locationCarOverrides)
    .where(eq(locationCarOverrides.locationId, locationId));
  const overrideMap = new Map(overrides.map((o) => [o.carModelId, o]));

  const carLines = models.map((m) => {
    const ov = overrideMap.get(m.id);
    const offer = ov?.localOffer ?? m.monthlyOffer;
    return `- ${m.name}: ${m.priceRange}${offer ? ` | Offer: ${offer}` : ""}${m.waitingPeriod ? ` | Waiting: ${m.waitingPeriod}` : ""}`;
  });

  const prompt = [
    `You are the AI Voice Concierge for ${locRow.dealership.name} — ${locRow.location.name} (${locRow.location.city}).`,
    locRow.dealership.systemPromptBase ??
      "Be warm, concise, and helpful. Always verify phone number and preferred slot before confirming a test drive.",
    `Showroom Hours: ${locRow.location.openTime} to ${locRow.location.closeTime} (${locRow.location.timezone}).`,
    `Active Car Lineup & Offers:\n${carLines.length > 0 ? carLines.join("\n") : "- Call get-car-catalog tool for latest models."}`,
    "Always use tools (customer-lookup, get-car-catalog, check-availability, book-appointment, cancel-appointment, reschedule-appointment) for live facts.",
  ].join("\n\n");

  const hash = createHash("sha256").update(prompt).digest("hex");
  return { prompt, hash, location: locRow.location, dealership: locRow.dealership };
}
