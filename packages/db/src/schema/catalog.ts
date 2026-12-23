import {
  boolean,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "./auth";
import { dealerships, locations } from "./tenancy";

export interface CarVariant {
  name: string;
  fuelType?: string;
  transmission?: string;
  exShowroomPriceInr?: number;
}

export const carModels = pgTable(
  "car_models",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealershipId: uuid("dealership_id")
      .notNull()
      .references(() => dealerships.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    variants: jsonb("variants").$type<CarVariant[]>().notNull().default([]),
    priceRange: text("price_range").notNull(),
    monthlyOffer: text("monthly_offer"),
    waitingPeriod: text("waiting_period"),
    specsSummary: text("specs_summary"),
    isTestDriveAvailable: boolean("is_test_drive_available").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("car_models_dealership_slug_uidx").on(table.dealershipId, table.slug),
    index("car_models_dealership_idx").on(table.dealershipId),
  ],
);

export const locationCarOverrides = pgTable(
  "location_car_overrides",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    carModelId: uuid("car_model_id")
      .notNull()
      .references(() => carModels.id, { onDelete: "cascade" }),
    localOffer: text("local_offer"),
    inStock: boolean("in_stock").notNull().default(true),
    testDriveAvailable: boolean("test_drive_available"),
    customNotes: text("custom_notes"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("location_car_overrides_uidx").on(table.locationId, table.carModelId)],
);

export const promptSyncLogs = pgTable(
  "prompt_sync_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    compiledPromptHash: text("compiled_prompt_hash").notNull(),
    compiledPromptPreview: text("compiled_prompt_preview"),
    status: text("status").notNull(),
    errorMessage: text("error_message"),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("prompt_sync_logs_location_idx").on(table.locationId)],
);
