import { createHmac, timingSafeEqual } from "node:crypto";
import type { BillingProviderName, SubscriptionStatus } from "@suri/shared";

export interface CheckoutSessionInput {
  organizationId: string;
  organizationName: string;
  billingEmail: string;
  planSlug: string;
  planName: string;
  amountInMinorUnits: number;
  currency: "INR" | "USD";
  successUrl: string;
  cancelUrl: string;
}

export interface CheckoutSessionResult {
  provider: BillingProviderName;
  checkoutId: string;
  checkoutUrl: string;
}

export interface CustomerPortalInput {
  externalCustomerId: string;
  returnUrl: string;
}

export interface NormalizedBillingEvent {
  provider: BillingProviderName;
  externalEventId: string;
  eventType: string;
  organizationId?: string;
  externalSubId?: string;
  externalCustomerId?: string;
  planSlug?: string;
  subscriptionStatus?: SubscriptionStatus;
  resetQuota?: boolean;
  transaction?: {
    gatewayTransactionId: string;
    baseAmount: number;
    currency: string;
    status: "succeeded" | "failed" | "refunded";
    invoiceUrl?: string;
  };
  rawPayload: Record<string, unknown>;
}

export interface BillingProviderAdapter {
  readonly name: BillingProviderName;
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult>;
  createCustomerPortal(input: CustomerPortalInput): Promise<{ portalUrl: string }>;
  verifyWebhook(headers: Headers, rawBody: string): boolean;
  normalizeSubscriptionEvent(payload: unknown): NormalizedBillingEvent;
}

function verifyHmac(secret: string, rawBody: string, signature: string | null): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const clean = signature.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(clean, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function mapGenericStatus(rawStatus: string): SubscriptionStatus | undefined {
  const s = rawStatus.toLowerCase();
  if (s.includes("trial")) return "trialing";
  if (
    s.includes("active") ||
    s.includes("charged") ||
    s.includes("paid") ||
    s.includes("succeeded")
  )
    return "active";
  if (s.includes("past_due") || s.includes("halted") || s.includes("failed")) return "past_due";
  if (s.includes("cancel") || s.includes("revoked")) return "canceled";
  return undefined;
}

export class RazorpayBillingAdapter implements BillingProviderAdapter {
  readonly name: BillingProviderName = "razorpay";

  constructor(private readonly webhookSecret?: string) {}

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    const checkoutId = `rzp_sub_${crypto.randomUUID()}`;
    return {
      provider: "razorpay",
      checkoutId,
      checkoutUrl: `https://rzp.io/i/${checkoutId}?org=${encodeURIComponent(input.organizationId)}`,
    };
  }

  async createCustomerPortal(input: CustomerPortalInput): Promise<{ portalUrl: string }> {
    return {
      portalUrl: `https://dashboard.razorpay.com/customer/${encodeURIComponent(input.externalCustomerId)}`,
    };
  }

  verifyWebhook(headers: Headers, rawBody: string): boolean {
    const secret = this.webhookSecret ?? process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return true;
    return verifyHmac(secret, rawBody, headers.get("x-razorpay-signature"));
  }

  normalizeSubscriptionEvent(payload: unknown): NormalizedBillingEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const eventId = String(p.event_id ?? p.id ?? crypto.randomUUID());
    const eventType = String(p.event ?? p.event_type ?? "subscription.charged");
    const notes = (p.notes ?? {}) as Record<string, unknown>;
    const subStatus = mapGenericStatus(String(p.status ?? eventType));
    const amount = Number(p.amount ?? 0);

    return {
      provider: "razorpay",
      externalEventId: eventId,
      eventType,
      organizationId: typeof notes.organization_id === "string" ? notes.organization_id : undefined,
      externalSubId: typeof p.subscription_id === "string" ? p.subscription_id : undefined,
      externalCustomerId: typeof p.customer_id === "string" ? p.customer_id : undefined,
      planSlug: typeof notes.plan_slug === "string" ? notes.plan_slug : undefined,
      subscriptionStatus: subStatus,
      resetQuota: eventType.includes("charged") || eventType.includes("activated"),
      transaction:
        amount > 0
          ? {
              gatewayTransactionId: String(p.payment_id ?? `rzp_pay_${eventId}`),
              baseAmount: amount,
              currency: String(p.currency ?? "INR"),
              status: eventType.includes("failed") ? "failed" : "succeeded",
              invoiceUrl: typeof p.invoice_url === "string" ? p.invoice_url : undefined,
            }
          : undefined,
      rawPayload: p,
    };
  }
}

export class StripeBillingAdapter implements BillingProviderAdapter {
  readonly name: BillingProviderName = "stripe";

  constructor(private readonly webhookSecret?: string) {}

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    const checkoutId = `cs_${crypto.randomUUID()}`;
    return {
      provider: "stripe",
      checkoutId,
      checkoutUrl: `https://checkout.stripe.com/c/pay/${checkoutId}`,
    };
  }

  async createCustomerPortal(input: CustomerPortalInput): Promise<{ portalUrl: string }> {
    return {
      portalUrl: `https://billing.stripe.com/p/session/${encodeURIComponent(input.externalCustomerId)}`,
    };
  }

  verifyWebhook(headers: Headers, rawBody: string): boolean {
    const secret = this.webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) return true;
    return verifyHmac(secret, rawBody, headers.get("stripe-signature"));
  }

  normalizeSubscriptionEvent(payload: unknown): NormalizedBillingEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const dataObj = ((p.data as Record<string, unknown> | undefined)?.object ?? p) as Record<
      string,
      unknown
    >;
    const meta = (dataObj.metadata ?? {}) as Record<string, unknown>;
    const eventId = String(p.id ?? crypto.randomUUID());
    const eventType = String(p.type ?? "invoice.paid");
    const amount = Number(dataObj.amount_paid ?? dataObj.amount ?? 0);

    return {
      provider: "stripe",
      externalEventId: eventId,
      eventType,
      organizationId: typeof meta.organization_id === "string" ? meta.organization_id : undefined,
      externalSubId:
        typeof dataObj.subscription === "string"
          ? dataObj.subscription
          : typeof dataObj.id === "string"
            ? dataObj.id
            : undefined,
      externalCustomerId: typeof dataObj.customer === "string" ? dataObj.customer : undefined,
      planSlug: typeof meta.plan_slug === "string" ? meta.plan_slug : undefined,
      subscriptionStatus: mapGenericStatus(String(dataObj.status ?? eventType)),
      resetQuota: eventType === "invoice.paid",
      transaction:
        amount > 0
          ? {
              gatewayTransactionId: String(dataObj.payment_intent ?? `stripe_tx_${eventId}`),
              baseAmount: amount,
              currency: String(dataObj.currency ?? "USD").toUpperCase(),
              status: eventType.includes("failed") ? "failed" : "succeeded",
              invoiceUrl:
                typeof dataObj.hosted_invoice_url === "string"
                  ? dataObj.hosted_invoice_url
                  : undefined,
            }
          : undefined,
      rawPayload: p,
    };
  }
}

export class PolarBillingAdapter implements BillingProviderAdapter {
  readonly name: BillingProviderName = "polar";

  constructor(private readonly webhookSecret?: string) {}

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    const checkoutId = `polar_${crypto.randomUUID()}`;
    return {
      provider: "polar",
      checkoutId,
      checkoutUrl: `https://polar.sh/checkout/${checkoutId}?plan=${encodeURIComponent(input.planSlug)}`,
    };
  }

  async createCustomerPortal(input: CustomerPortalInput): Promise<{ portalUrl: string }> {
    return {
      portalUrl: `https://polar.sh/portal/${encodeURIComponent(input.externalCustomerId)}`,
    };
  }

  verifyWebhook(headers: Headers, rawBody: string): boolean {
    const secret = this.webhookSecret ?? process.env.POLAR_WEBHOOK_SECRET;
    if (!secret) return true;
    return verifyHmac(secret, rawBody, headers.get("webhook-signature"));
  }

  normalizeSubscriptionEvent(payload: unknown): NormalizedBillingEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const data = (p.data ?? p) as Record<string, unknown>;
    const meta = (data.metadata ?? {}) as Record<string, unknown>;
    const eventId = String(p.id ?? p.event_id ?? crypto.randomUUID());
    const eventType = String(p.type ?? "subscription.active");

    return {
      provider: "polar",
      externalEventId: eventId,
      eventType,
      organizationId: typeof meta.organization_id === "string" ? meta.organization_id : undefined,
      externalSubId: typeof data.id === "string" ? data.id : undefined,
      externalCustomerId: typeof data.customer_id === "string" ? data.customer_id : undefined,
      planSlug: typeof meta.plan_slug === "string" ? meta.plan_slug : undefined,
      subscriptionStatus: mapGenericStatus(String(data.status ?? eventType)),
      resetQuota: eventType.includes("active") || eventType.includes("renewed"),
      rawPayload: p,
    };
  }
}

export class DodoBillingAdapter implements BillingProviderAdapter {
  readonly name: BillingProviderName = "dodo";

  constructor(private readonly webhookSecret?: string) {}

  async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSessionResult> {
    const checkoutId = `dodo_${crypto.randomUUID()}`;
    return {
      provider: "dodo",
      checkoutId,
      checkoutUrl: `https://checkout.dodopayments.com/session/${checkoutId}`,
    };
  }

  async createCustomerPortal(input: CustomerPortalInput): Promise<{ portalUrl: string }> {
    return {
      portalUrl: `https://app.dodopayments.com/customer/${encodeURIComponent(input.externalCustomerId)}`,
    };
  }

  verifyWebhook(headers: Headers, rawBody: string): boolean {
    const secret = this.webhookSecret ?? process.env.DODO_WEBHOOK_SECRET;
    if (!secret) return true;
    return verifyHmac(secret, rawBody, headers.get("webhook-signature"));
  }

  normalizeSubscriptionEvent(payload: unknown): NormalizedBillingEvent {
    const p = (payload ?? {}) as Record<string, unknown>;
    const data = (p.data ?? p) as Record<string, unknown>;
    const meta = (data.metadata ?? {}) as Record<string, unknown>;
    const eventId = String(p.business_id ?? p.id ?? crypto.randomUUID());
    const eventType = String(p.type ?? "subscription.active");
    const amount = Number(data.total_amount ?? data.amount ?? 0);

    return {
      provider: "dodo",
      externalEventId: eventId,
      eventType,
      organizationId: typeof meta.organization_id === "string" ? meta.organization_id : undefined,
      externalSubId: typeof data.subscription_id === "string" ? data.subscription_id : undefined,
      externalCustomerId: typeof data.customer_id === "string" ? data.customer_id : undefined,
      planSlug: typeof meta.plan_slug === "string" ? meta.plan_slug : undefined,
      subscriptionStatus: mapGenericStatus(String(data.status ?? eventType)),
      resetQuota: eventType.includes("active") || eventType.includes("renewed"),
      transaction:
        amount > 0
          ? {
              gatewayTransactionId: String(data.payment_id ?? `dodo_tx_${eventId}`),
              baseAmount: amount,
              currency: String(data.currency ?? "INR"),
              status: eventType.includes("failed") ? "failed" : "succeeded",
            }
          : undefined,
      rawPayload: p,
    };
  }
}

export function computeGstBreakdown(baseAmount: number, currency: string) {
  if (currency.toUpperCase() !== "INR") {
    return { baseAmount, cgstAmount: 0, sgstAmount: 0, totalAmount: baseAmount };
  }
  const cgstAmount = Math.round(baseAmount * 0.09);
  const sgstAmount = Math.round(baseAmount * 0.09);
  return {
    baseAmount,
    cgstAmount,
    sgstAmount,
    totalAmount: baseAmount + cgstAmount + sgstAmount,
  };
}

export class BillingAdapterRegistry {
  constructor(private readonly adapters: Record<BillingProviderName, BillingProviderAdapter>) {}

  getAdapter(provider: BillingProviderName): BillingProviderAdapter {
    return this.adapters[provider];
  }

  selectForRegion(
    currency: "INR" | "USD",
    preferred?: BillingProviderName,
  ): BillingProviderAdapter {
    if (preferred) return this.adapters[preferred];
    return currency === "INR" ? this.adapters.razorpay : this.adapters.stripe;
  }
}

export function createDefaultBillingRegistry(): BillingAdapterRegistry {
  return new BillingAdapterRegistry({
    razorpay: new RazorpayBillingAdapter(),
    stripe: new StripeBillingAdapter(),
    polar: new PolarBillingAdapter(),
    dodo: new DodoBillingAdapter(),
  });
}
