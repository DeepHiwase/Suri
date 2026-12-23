import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { organizations } from "./auth";
import { locations } from "./tenancy";

export const phoneNumbers = pgTable(
  "phone_numbers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    e164Number: text("e164_number").notNull().unique(),
    telephonyProvider: text("telephony_provider").notNull().default("sarvam"),
    status: text("status").notNull().default("AVAILABLE"),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    inboundEnabled: boolean("inbound_enabled").notNull().default(true),
    outboundEnabled: boolean("outbound_enabled").notNull().default(true),
    assignedAt: timestamp("assigned_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("phone_numbers_org_idx").on(table.organizationId),
    index("phone_numbers_location_idx").on(table.locationId),
  ],
);

export const voiceAgentBindings = pgTable("voice_agent_bindings", {
  id: uuid("id").defaultRandom().primaryKey(),
  locationId: uuid("location_id")
    .notNull()
    .unique()
    .references(() => locations.id, { onDelete: "cascade" }),
  primaryProvider: text("primary_provider").notNull().default("sarvam"),
  primaryAgentId: text("primary_agent_id").notNull(),
  fallbackProvider: text("fallback_provider").notNull().default("elevenlabs"),
  fallbackAgentId: text("fallback_agent_id"),
  isActive: boolean("is_active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const providerHealthLogs = pgTable(
  "provider_health_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    providerType: text("provider_type").notNull(),
    providerName: text("provider_name").notNull(),
    status: text("status").notNull(),
    latencyMs: integer("latency_ms"),
    errorMessage: text("error_message"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("provider_health_logs_provider_idx").on(table.providerType, table.providerName),
    index("provider_health_logs_created_idx").on(table.createdAt),
  ],
);
