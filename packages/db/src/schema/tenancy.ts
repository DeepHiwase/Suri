import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { members, organizations } from "./auth";

export const dealerships = pgTable(
  "dealerships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    brand: text("brand").notNull(),
    slug: text("slug").notNull(),
    systemPromptBase: text("system_prompt_base"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("dealerships_org_slug_uidx").on(table.organizationId, table.slug),
    index("dealerships_org_idx").on(table.organizationId),
  ],
);

export const locations = pgTable(
  "locations",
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
    city: text("city").notNull(),
    address: text("address"),
    phone: text("phone"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    openTime: text("open_time").notNull().default("10:00"),
    closeTime: text("close_time").notNull().default("18:00"),
    slotDurationMin: integer("slot_duration_min").notNull().default(45),
    bufferMin: integer("buffer_min").notNull().default(15),
    apiKeyHash: text("api_key_hash").notNull().unique(),
    apiKeyPrefix: text("api_key_prefix").notNull(),
    calendarProvider: text("calendar_provider").notNull().default("none"),
    calendarId: text("calendar_id"),
    calendarTokensEncrypted: text("calendar_tokens_encrypted"),
    calendarWatchChannelId: text("calendar_watch_channel_id"),
    calendarWatchExpiration: timestamp("calendar_watch_expiration", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("locations_dealership_slug_uidx").on(table.dealershipId, table.slug),
    index("locations_org_idx").on(table.organizationId),
    index("locations_dealership_idx").on(table.dealershipId),
  ],
);

export const memberAccess = pgTable(
  "member_access",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    memberId: uuid("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealershipId: uuid("dealership_id").references(() => dealerships.id, { onDelete: "cascade" }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    permissions: jsonb("permissions").$type<Record<string, boolean>>().notNull().default({}),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("member_access_member_idx").on(table.memberId),
    index("member_access_org_idx").on(table.organizationId),
    index("member_access_dealership_idx").on(table.dealershipId),
    index("member_access_location_idx").on(table.locationId),
  ],
);
