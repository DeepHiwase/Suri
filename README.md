# Suri — Multi-Tenant AI Voice Agent Management Platform

**Suri** is a production-grade, subscription-based SaaS platform for managing AI Voice Agents across multiple car dealerships (organizations). Built from the ground up to replace the earlier n8n prototype (`sarvamji`), Suri prioritizes **low latency, durable execution, provider failover, strict multi-tenant isolation, and rigorous failure testing**.

---

## 1. Vision & Why Suri Exists

Car dealerships miss leads when calls go unanswered or follow-ups slip through the cracks. Suri gives every dealership a 24/7 AI Voice Agent that answers customer calls, looks up history, checks showroom test-drive availability, books/cancels/reschedules appointments, logs structured call intelligence, and triggers automated outbound follow-up calls.

### Lessons Learned from `sarvamji` (v0)
| Area | `sarvamji` (Prototype) | `Suri` (Production SaaS) |
| :--- | :--- | :--- |
| **Workflow Engine** | n8n (high latency, brittle JSON nodes, hard to test) | **Durable Functions** (typed TypeScript, step retries, sandboxed execution, fast) |
| **Voice Providers** | Coupled to Sarvam AI | **Adapter Pattern** (`Sarvam` default + `ElevenLabs` fallback + circuit breaker) |
| **Billing** | None | **Adapter Pattern** (`Razorpay`, `Stripe`, `Polar`, `Dodo`) with plan quotas |
| **Tenancy** | Single dealership (`Patni Skoda`) | **Multi-Tenant** (Dealership Webapp + Super-Admin Platform Console) |
| **Primary Storage** | Google Sheets + Google Calendar | **PostgreSQL (Prisma)** as source of truth + async Google Calendar sync |
| **Testing** | Manual | **Automated Failure & Chaos Testing** (`bun test`) |

---

## 2. Core Personas & Dashboards

1. **Super-Admin (Platform Owner)**
   - Manage all onboarded dealerships (organizations) in a single console.
   - Monitor subscription status, plan quotas, call-minute usage, and billing health.
   - Inspect Voice & Billing provider health, failover events, and dead-letter queues.
   - Onboard, suspend, or configure dealerships and API keys.

2. **Dealership Admin & Staff (Tenant Webapp)**
   - View and filter customers/leads (`HOT`, `WARM`, `COLD`), interested car models, and budgets.
   - Inspect timestamped call logs, full speaker-separated transcripts, and AI-extracted deal summaries.
   - Manage showroom test-drive appointments (booked, cancelled, rescheduled, completed).
   - Schedule or trigger follow-up calls and add manual post-call/telephony notes.
   - Manage dealership team members and showroom hours/timezone.

---

## 3. MVP Scope (v1.0 — Ship Fast & Accurate)

### In Scope for MVP
- **Multi-Tenant Auth & RBAC:** Better Auth + Organization/Dealership isolation (`super_admin`, `dealer_admin`, `dealer_staff`) + per-dealership `x-api-key` for voice agent webhooks.
- **Voice Provider Adapter + Failover:** Default **Sarvam AI**, automatic fallback to **ElevenLabs** on timeout/5xx/circuit-open, with normalized inbound/outbound contracts.
- **Core Voice Tool Endpoints (5 Real-Time Tools):**
  - `POST /api/v1/tools/customer-lookup`
  - `POST /api/v1/tools/check-availability`
  - `POST /api/v1/tools/book-appointment` (transactional double-booking guard)
  - `POST /api/v1/tools/cancel-appointment`
  - `POST /api/v1/tools/reschedule-appointment` (create-new-before-delete-old safety)
- **Durable Agent Workflows:**
  - **Post-Call Intelligence Pipeline:** Idempotent webhook ingestion → `CallLog` persistence → LLM extraction (sentiment, budget, car interest, buying timeline, closing tips) → `Customer` upsert → automatic follow-up creation.
  - **Outbound Reminder & Follow-Up Scheduler:** Durable cron running during showroom hours (e.g., `10:00–18:00 Asia/Kolkata`) to place confirmation/follow-up calls via the active Voice Adapter.
- **Subscription & Billing Adapter:** Unified `BillingProviderAdapter` supporting **Razorpay / Stripe / Polar / Dodo**, plan enforcement, and idempotent webhook state sync.
- **Two-Tier Next.js Dashboard:** Dealership Cockpit + Super-Admin Management Console.
- **Failure & Chaos Test Suite:** Automated tests for provider failover, race conditions, webhook replays, and tenant data isolation.

### Out of Scope for MVP (Post-MVP v1.1+)
- Visual drag-and-drop workflow builder.
- Automated WhatsApp/SMS drip campaigns (MVP provides 1-click manual WhatsApp links).
- Custom per-dealership voice cloning.
- Multi-branch dealership hierarchies under a single parent group.

---

## 4. Tech Stack

- **Runtime, Package Manager & Test Runner:** [Bun](https://bun.sh/)
- **Framework (Webapp + API):** [Next.js](https://nextjs.org/) (App Router, React, TypeScript)
- **Authentication & Multi-Tenancy:** [Better Auth](https://www.better-auth.com/)
- **Database & ORM:** PostgreSQL + [Prisma](https://www.prisma.io/)
- **Durable Execution:** Durable Functions engine (e.g., Trigger.dev or Inngest — replacing n8n)
- **UI & Styling:** Tailwind CSS + shadcn/ui
- **Formatting & Linting:** Prettier + ESLint

---

## 5. System Architecture

```mermaid
flowchart TB
    Caller["Customer Phone Call"] -->|"Primary"| Sarvam["Sarvam AI Voice"]
    Caller -->|"Failover"| Eleven["ElevenLabs Voice"]

    Sarvam -->|"Tool Calls & Webhooks"| API["Suri API Gateway (Next.js / Bun)"]
    Eleven -->|"Tool Calls & Webhooks"| API

    API --> Auth["Better Auth\n(Multi-Tenant RBAC + API Keys)"]
    API --> VoiceAdapter["VoiceProviderAdapter\n(Circuit Breaker + Failover)"]
    API --> BillingAdapter["BillingProviderAdapter\n(Stripe / Polar / Razorpay / Dodo)"]
    API --> Durable["Durable Execution Engine\n(Post-Call LLM, Follow-ups, Calendar Sync)"]

    API --> DB[("PostgreSQL + Prisma")]
    Durable --> DB
    Durable -->|"Async Sync"| GCal["Google Calendar"]
```

---

## 6. Adapter Pattern Design

### A. Voice Provider Adapter (`VoiceProviderAdapter`)
Decouples Suri's business logic from any single voice AI vendor:
- **Providers:** `SarvamVoiceAdapter` (default), `ElevenLabsVoiceAdapter` (fallback).
- **Capabilities:**
  - `verifyWebhookSignature(headers, rawBody)`
  - `normalizeCallEndEvent(payload)` → unified `NormalizedCallEvent`
  - `placeOutboundCall(request)` → unified call dispatch
  - `healthCheck()` → latency & error-rate tracking
- **Failover Policy:** If the primary provider fails, times out, or trips the circuit breaker, Suri automatically routes outbound calls to the fallback provider and records a `ProviderHealthLog` event visible in the Super-Admin dashboard.

### B. Subscription & Billing Adapter (`BillingProviderAdapter`)
Decouples subscription management from payment gateways:
- **Providers:** `RazorpayAdapter`, `StripeAdapter`, `PolarAdapter`, `DodoAdapter`.
- **Capabilities:**
  - `createCheckoutSession(dealership, plan)`
  - `createCustomerPortal(dealership)`
  - `verifyWebhook(headers, rawBody)`
  - `normalizeSubscriptionEvent(payload)` → `trialing | active | past_due | canceled`
- **Routing / Failover:** Supports regional routing (e.g., Razorpay/Dodo for India, Stripe/Polar for global) and clean provider switching without touching core quota/entitlement logic.

---

## 7. Core Data Model (PostgreSQL + Prisma)

- **Auth & Tenancy:** `User`, `Session`, `Account`, `Verification` (Better Auth) + `Dealership` (organization, slug, timezone, showroom hours, API key hash, active voice provider, calendar ID).
- **Billing:** `Plan`, `Subscription` (provider, external ID, status, current period, call-minute quota & usage), `BillingEvent` (idempotency log).
- **CRM & Voice Operations:**
  - `Customer` (unique per `dealershipId + phone`, lead stage `HOT|WARM|COLD`, budget, interested models, cumulative AI deal summary).
  - `Enquiry` (appointment checks, bookings, cancellations, reschedules, slot timestamps, calendar event ID, status).
  - `CallLog` (provider call ID, voice provider, call type `INBOUND|OUTBOUND_REMINDER|OUTBOUND_FOLLOWUP`, duration, raw transcript, LLM summary, sentiment, next action).
  - `FollowUp` (scheduled time, reason, status `PENDING|COMPLETED|FAILED|CANCELLED`, linked `CallLog`).
  - `DealerNote` (manual staff notes appended alongside AI summaries).
  - `ProviderHealthLog` (failover events, latency spikes, errors for Super-Admin observability).

---

## 8. Standardized Voice Tool API Contract

All real-time voice tool endpoints preserve a strict, voice-friendly JSON contract (**no `status` field in the API response payload**):

```json
{
  "action": "book_appointment",
  "success": true,
  "error_code": null,
  "message": "Appointment booked for 2026-12-23 at 11:00.",
  "spoken_message": "Your test drive for the Skoda Kushaq is confirmed for tomorrow at 11 AM.",
  "data": {
    "appointment_start": "2026-12-23T11:00:00+05:30",
    "appointment_end": "2026-12-23T11:45:00+05:30"
  }
}
```

Standardized `error_code` values: `unauthorized`, `missing_required_fields`, `invalid_phone`, `invalid_date_time`, `past_appointment`, `outside_showroom_hours`, `slot_unavailable`, `appointment_not_found`, `quota_exceeded`, `provider_unavailable`, `internal_error`.

---

## 9. Phased Delivery Roadmap

1. **Phase 0 — Blueprint & Setup (Current)**
   - Finalize `README.md`, lock architectural decisions, initialize Bun + Next.js + Prisma + Better Auth + Prettier repo.
2. **Phase 1 — Backend Core, Auth & Multi-Tenancy**
   - Prisma schema & migrations, Better Auth RBAC (`super_admin`, `dealer_admin`, `dealer_staff`), tenant scoping middleware, API key auth.
3. **Phase 2 — Voice Adapter, Tool APIs & Durable Workflows**
   - `VoiceProviderAdapter` (Sarvam + ElevenLabs + failover), 5 core appointment/customer tool endpoints, Durable post-call LLM pipeline & outbound follow-up scheduler.
4. **Phase 3 — Billing Adapter & Subscription Gating**
   - `BillingProviderAdapter` (Razorpay/Stripe/Polar/Dodo), idempotent webhook handler, plan quota enforcement.
5. **Phase 4 — Frontend Dashboards**
   - Dealership Cockpit (Leads, Call Logs, Transcripts, Appointments, Follow-ups, Manual Notes).
   - Super-Admin Console (All Organizations, Subscriptions, Usage, Provider Health).
6. **Phase 5 — Rigorous Failure Testing & Launch**
   - Chaos/failure injection tests, load/concurrency tests, production deployment checklist.

---

## 10. Rigorous Testing & Reliability Standards

Because Suri is a paid SaaS handling live customer calls, every critical path must have automated `bun test` coverage before shipping:
- **Provider Failover Tests:** Simulate Sarvam 500s / timeouts and verify automatic switch to ElevenLabs + health logging.
- **Double-Booking Race Condition Tests:** Concurrent `book-appointment` requests for the same dealership & slot must allow exactly 1 booking and return `slot_unavailable` for the rest.
- **Webhook Idempotency Tests:** Replaying identical call-end or billing webhooks must not duplicate `CallLog`, increment `totalCallsCount` twice, or corrupt subscription state.
- **Multi-Tenant Isolation Tests:** Verify Dealership A can never read or mutate Dealership B's customers, enquiries, or call logs.
- **Quota & Billing Failure Tests:** Verify graceful handling of `past_due` / `quota_exceeded` states without crashing active inbound calls.
