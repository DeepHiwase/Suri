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

export const plans = pgTable("plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  monthlyMinutes: integer("monthly_minutes").notNull(),
  maxLocations: integer("max_locations").notNull(),
  priceInrPaise: integer("price_inr_paise").notNull(),
  priceUsdCents: integer("price_usd_cents").notNull(),
  features: jsonb("features").$type<string[]>().notNull().default([]),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const subscriptions = pgTable("subscriptions", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  planId: uuid("plan_id")
    .notNull()
    .references(() => plans.id, { onDelete: "restrict" }),
  provider: text("provider").notNull(),
  externalSubId: text("external_sub_id"),
  externalCustomerId: text("external_customer_id"),
  status: text("status").notNull().default("trialing"),
  minutesUsed: integer("minutes_used").notNull().default(0),
  alert80Sent: boolean("alert_80_sent").notNull().default(false),
  alert100Sent: boolean("alert_100_sent").notNull().default(false),
  currentPeriodStart: timestamp("current_period_start", { withTimezone: true })
    .notNull()
    .defaultNow(),
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const billingTransactions = pgTable(
  "billing_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscriptions.id, {
      onDelete: "set null",
    }),
    provider: text("provider").notNull(),
    gatewayTransactionId: text("gateway_transaction_id").notNull().unique(),
    baseAmount: integer("base_amount").notNull(),
    cgstAmount: integer("cgst_amount").notNull().default(0),
    sgstAmount: integer("sgst_amount").notNull().default(0),
    totalAmount: integer("total_amount").notNull(),
    currency: text("currency").notNull().default("INR"),
    status: text("status").notNull(),
    invoiceUrl: text("invoice_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("billing_tx_org_idx").on(table.organizationId, table.createdAt)],
);

export const billingEvents = pgTable("billing_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  provider: text("provider").notNull(),
  externalEventId: text("external_event_id").notNull().unique(),
  eventType: text("event_type").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const platformSettings = pgTable("platform_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  singletonKey: text("singleton_key").notNull().unique().default("default"),
  maintenanceMode: boolean("maintenance_mode").notNull().default(false),
  maintenanceMessage: text("maintenance_message"),
  defaultTrialMinutes: integer("default_trial_minutes").notNull().default(100),
  defaultVoiceProvider: text("default_voice_provider").notNull().default("sarvam"),
  lowQuotaAlertPercent: integer("low_quota_alert_percent").notNull().default(80),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
