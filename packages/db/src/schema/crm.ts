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
import { organizations, users } from "./auth";
import { dealerships, locations } from "./tenancy";

export const customers = pgTable(
  "customers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealershipId: uuid("dealership_id")
      .notNull()
      .references(() => dealerships.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    phone: text("phone").notNull(),
    countryCode: text("country_code").notNull().default("+91"),
    customerName: text("customer_name"),
    preferredLanguage: text("preferred_language").notNull().default("en"),
    interestedCarModels: text("interested_car_models").array().notNull().default([]),
    statedBudget: text("stated_budget"),
    budgetBracket: text("budget_bracket"),
    leadStage: text("lead_stage").notNull().default("WARM"),
    purchaseTimeline: text("purchase_timeline"),
    exchangeInterested: boolean("exchange_interested").notNull().default(false),
    financeInterested: boolean("finance_interested").notNull().default(false),
    cumulativeDealSummary: text("cumulative_deal_summary"),
    totalCallsCount: integer("total_calls_count").notNull().default(0),
    lastContactedAt: timestamp("last_contacted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("customers_location_phone_uidx").on(table.locationId, table.phone),
    index("customers_org_phone_idx").on(table.organizationId, table.phone),
    index("customers_location_stage_idx").on(table.locationId, table.leadStage),
  ],
);

export const enquiries = pgTable(
  "enquiries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealershipId: uuid("dealership_id")
      .notNull()
      .references(() => dealerships.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    carModel: text("car_model").notNull(),
    requestedDate: text("requested_date").notNull(),
    requestedTime: text("requested_time").notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }).notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("booked"),
    externalCalendarEventId: text("external_calendar_event_id"),
    source: text("source").notNull().default("voice_agent"),
    cancellationReason: text("cancellation_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("enquiries_location_slot_idx").on(
      table.locationId,
      table.status,
      table.startAt,
      table.blockedUntil,
    ),
    index("enquiries_customer_idx").on(table.customerId),
    index("enquiries_ext_cal_idx").on(table.externalCalendarEventId),
  ],
);

export const callLogs = pgTable(
  "call_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    dealershipId: uuid("dealership_id")
      .notNull()
      .references(() => dealerships.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    providerCallId: text("provider_call_id").notNull().unique(),
    voiceProvider: text("voice_provider").notNull(),
    callType: text("call_type").notNull().default("INBOUND"),
    durationSeconds: integer("duration_seconds").notNull().default(0),
    billedMinutes: integer("billed_minutes").notNull().default(0),
    rawTranscript: text("raw_transcript").notNull().default(""),
    callSummary: text("call_summary"),
    sentiment: text("sentiment"),
    customerInterest: text("customer_interest"),
    nextAction: text("next_action"),
    extractedMetadata: jsonb("extracted_metadata")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("call_logs_location_idx").on(table.locationId, table.createdAt),
    index("call_logs_customer_idx").on(table.customerId),
  ],
);

export const dealerNotes = pgTable(
  "dealer_notes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    locationId: uuid("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    note: text("note").notNull(),
    mergedIntoAiSummary: boolean("merged_into_ai_summary").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("dealer_notes_customer_idx").on(table.customerId, table.createdAt)],
);
