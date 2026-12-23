# Suri — Multi-Tenant AI Voice Agent Management Platform

**Suri** is a production-grade, subscription-based SaaS platform for managing AI Voice Agents across multi-brand, multi-location car dealership groups. Built from the ground up to replace the earlier n8n prototype (`sarvamji`), Suri prioritizes **low latency, durable execution, provider failover, strict 3-level multi-tenant isolation, and rigorous failure testing**.

---

## 1. Vision & Why Suri Exists

Car dealership groups lose high-intent buyers when inbound calls go unanswered, showroom schedules conflict, or outbound follow-ups slip through the cracks. Suri gives every dealership showroom a 24/7 AI Voice Agent that recognizes returning callers, answers live car/offer questions, checks showroom test-drive slots, books/cancels/reschedules appointments atomically, extracts structured deal intelligence, and executes automated follow-up calls.

### Lessons Learned from `sarvamji` (v0)

| Area                | `sarvamji` (Prototype)                               | `Suri` (Production SaaS)                                                                       |
| :------------------ | :--------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| **Workflow Engine** | n8n (high latency, brittle JSON nodes, hard to test) | **Inngest Durable Workflows** (typed TypeScript, step retries, fan-out, cron)                  |
| **Voice Providers** | Coupled to Sarvam AI                                 | **Adapter Pattern** (`Sarvam` default + `ElevenLabs` fallback + circuit breaker)               |
| **Billing**         | None                                                 | **Adapter Pattern** (`Razorpay`, `Stripe`, `Polar`, `Dodo`) + GST-ready records                |
| **Calendar**        | Google Calendar as primary DB                        | **PostgreSQL-First** + **2-Way `CalendarProviderAdapter`** (Google Calendar)                   |
| **Tenancy**         | Single dealership (`Patni Skoda`)                    | **3-Level Tenancy** (`Organization → Dealership → Location`) + Super-Admin Console             |
| **Auth**            | Hardcoded `x-api-key` only                           | **Better Auth** (Web cookies + Mobile `bearer` tokens + Org/Admin RBAC + Location `x-api-key`) |
| **ORM & IDs**       | Google Sheets / Legacy MariaDB auto-increment        | **Drizzle ORM + PostgreSQL (`uuid` PKs everywhere)**                                           |
| **Testing**         | Manual                                               | **Automated Failure, Race Condition & Chaos Testing** (`bun test`)                             |

---

## 2. Monorepo Structure (Bun Workspaces)

```text
Suri/
├── apps/
│   ├── api/                 # @suri/api — Bun + Hono Backend API Gateway, Webhooks & Inngest
│   └── web/                 # @suri/web — Next.js App Router (Dealership Cockpit + Super-Admin)
├── packages/
│   ├── shared/              # @suri/shared — Zod schemas, Voice API contract, phone/date helpers
│   ├── db/                  # @suri/db — Drizzle ORM PostgreSQL schema (UUIDs) & migrations
│   ├── auth/                # @suri/auth — Better Auth (organization, admin, bearer) + 3-level RBAC
│   ├── core/                # @suri/core — Voice/Billing/Calendar Adapters & Domain Services
│   └── workflows/           # @suri/workflows — Inngest Durable Functions
├── docker-compose.yml       # Local PostgreSQL 16
└── package.json             # Bun Workspaces root
```

---

## 3. Three-Level Automotive Hierarchy & RBAC

```text
Organization (Dealer Group / Owner) ── e.g., "Patni Group" (Owns Subscription, Quota, Billing)
 └── Dealership (Brand Franchise)    ── e.g., "Patni Skoda", "Patni Hyundai" (Owns Car Catalog & Brand Prompt)
      └── Location (Showroom)        ── e.g., "Nagpur", "Amravati" (Owns Hours, Calendar, Phone Number, API Key)
```

| Role                                  | Scope        | Permissions                                                                               |
| :------------------------------------ | :----------- | :---------------------------------------------------------------------------------------- |
| `super_admin`                         | Platform     | All Organizations, Billing, Phone Number Pool, Provider Health, Platform Settings         |
| `org_owner` / `org_admin`             | Organization | All Dealerships & Locations in group, Subscription/Plan, Team Invites                     |
| `dealership_admin`                    | Dealership   | All Locations under one brand (e.g., Patni Skoda Nagpur + Amravati), Car Catalog & Offers |
| `location_manager` / `location_staff` | Location     | Only their showroom's Customers, Calls, Calendar, Bulk Cancel, Follow-ups, Notes          |

---

## 4. Database Schema Modules (PostgreSQL + Drizzle + UUID)

1. **Auth & 3-Level Tenancy:** `users`, `sessions`, `accounts`, `verifications`, `organizations`, `members`, `invitations` (Better Auth) + `dealerships`, `locations`, `member_access`.
2. **Dynamic Catalog, Offers & Prompts:** `car_models`, `location_car_overrides`, `prompt_sync_logs`.
3. **Telephony & Providers:** `phone_numbers` (pool & assignment), `voice_agent_bindings` (primary + fallback agent IDs), `provider_health_logs`.
4. **Voice CRM & Showroom Calendar:** `customers` (unique per `location_id + phone`), `enquiries` (slots/bookings/cancellations), `call_logs` (idempotent `provider_call_id`), `dealer_notes`.
5. **Durable Follow-Ups & Alerts:** `follow_ups` (with attempt count & error tracking), `alerts` (`HOT_LEAD`, `LOW_QUOTA`, `PROVIDER_FAILOVER`, `PAYMENT_FAILED`).
6. **Billing & Platform Settings:** `plans`, `subscriptions`, `billing_transactions` (GST-ready `base_amount`, `cgst_amount`, `sgst_amount`, `total_amount`), `billing_events` (webhook idempotency), `platform_settings`.

---

## 5. Core Workflows

### A. Inbound Call & Real-Time Voice Tools

```mermaid
flowchart TD
    Call["Customer Calls Location Number"] --> VoiceAI["Voice Provider\n(Sarvam Primary / ElevenLabs Fallback)"]
    VoiceAI -->|"Tool Call + x-api-key"| AuthMW["API Gateway\nVerify x-api-key & Resolve Location"]
    AuthMW --> QuotaCheck{"Org Subscription Active\n& Minutes Remaining?"}
    QuotaCheck -->|"Quota Exceeded / Past Due"| Graceful["Return spoken_message:\nTake callback details & alert Org Owner"]
    QuotaCheck -->|"OK"| ToolRouter{"6 Real-Time Voice Tools"}
    ToolRouter --> T1["customer-lookup"]
    ToolRouter --> T2["get-car-catalog (live cars & monthly offers)"]
    ToolRouter --> T3["check-availability (+ 3 alternate slots)"]
    ToolRouter --> T4["book-appointment (PG lock + async Calendar sync)"]
    ToolRouter --> T5["cancel-appointment"]
    ToolRouter --> T6["reschedule-appointment (book new slot FIRST, then cancel old)"]
```

### B. Post-Call Intelligence, Showroom Calendar & Failover

1. **Post-Call Pipeline (Inngest):** Idempotent webhook ingestion → `call_logs` + increment `subscriptions.minutes_used` → LLM deal intelligence extraction (`sentiment`, `leadStage`, `statedBudget`, `interestedCarModels`, `nextAction`) → `customers.cumulative_deal_summary` upsert → `HOT_LEAD` alert → automatic `follow_ups`.
2. **Showroom Calendar & Bulk "Cancel All" Fan-Out:** Staff cancel multiple slots (e.g., holiday/rain) → PG transaction marks `enquiries` cancelled → async Google Calendar deletion → Inngest fans out `SHOWROOM_CANCELLED` outbound AI calls to apologize and rebook each customer.
3. **Outbound Scheduler + Circuit Breaker:** Durable cron respects each Location's `timezone` and `open_time..close_time`, calls via Sarvam AI, automatically fails over to ElevenLabs on timeout/5xx/circuit-open, and logs to `provider_health_logs`.
4. **Dynamic Catalog & Prompt Sync:** Editing `car_models` / monthly offers immediately updates `get-car-catalog` and triggers an async prompt compile + push to Sarvam and ElevenLabs agents.
5. **Billing & Quota Enforcement:** `BillingProviderAdapter` routes Razorpay / Stripe / Polar / Dodo checkouts, verifies & deduplicates webhooks via `billing_events`, records GST-ready `billing_transactions`, and sends 80% / 100% quota alerts.

---

## 6. Standardized Voice Tool API Contract

All real-time voice tool endpoints preserve a strict, voice-friendly JSON contract (**no `status` field in the API response payload**):

```json
{
  "action": "book_appointment",
  "success": true,
  "error_code": null,
  "booked": true,
  "available": false,
  "message": "Appointment booked for 2026-12-23 at 11:00.",
  "spoken_message": "Your test drive for the Skoda Kushaq is confirmed for 11 AM.",
  "data": {
    "enquiry_id": "...",
    "appointment_start": "2026-12-23T11:00:00+05:30",
    "appointment_end": "2026-12-23T11:45:00+05:30"
  }
}
```

Standardized `error_code` values: `unauthorized`, `missing_required_fields`, `invalid_phone`, `invalid_date_time`, `past_appointment`, `outside_showroom_hours`, `slot_unavailable`, `appointment_not_found`, `reschedule_slot_unavailable`, `quota_exceeded`, `provider_unavailable`, `internal_error`.

---

## 7. Local Development

```bash
# 1. Start PostgreSQL
docker compose up -d

# 2. Install workspace dependencies
bun install

# 3. Copy environment variables & push schema
cp .env.example .env
bun --filter @suri/db db:push

# 4. Run tests & typecheck
bun test
bun run typecheck

# 5. Start Backend API (port 3001)
bun run dev:api

# 6. In a second terminal, start the web app (port 3000)
bun run dev:web
```

Open [http://localhost:3000](http://localhost:3000) and create your account. New accounts have the `user` role. To bootstrap the first super admin, update your own account in the Suri PostgreSQL database using an authorized database connection:

```sql
UPDATE users
SET role = 'super_admin', updated_at = now()
WHERE email = 'your-account@example.com'
RETURNING email, role;
```

Sign out and back in to open `/admin`. The backend checks the role on every admin API request.
If the API runs at a different URL, set `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` and set `NEXT_PUBLIC_APP_URL` in the root `.env` to the web app's origin so Better Auth trusts it.
