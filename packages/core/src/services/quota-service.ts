import {
  alerts,
  eq,
  organizations,
  plans,
  platformSettings,
  sql,
  subscriptions,
  type SuriDatabase,
} from "@suri/db";

export interface QuotaCheckResult {
  allowed: boolean;
  reason?: "no_subscription" | "subscription_inactive" | "quota_exceeded" | "maintenance_mode";
  minutesRemaining: number;
  monthlyMinutes: number;
  minutesUsed: number;
  subscriptionStatus?: string;
}

export async function checkOrganizationQuota(
  db: SuriDatabase,
  organizationId: string,
): Promise<QuotaCheckResult> {
  const settingsRows = await db
    .select()
    .from(platformSettings)
    .where(eq(platformSettings.singletonKey, "default"))
    .limit(1);
  if (settingsRows[0]?.maintenanceMode) {
    return {
      allowed: false,
      reason: "maintenance_mode",
      minutesRemaining: 0,
      monthlyMinutes: 0,
      minutesUsed: 0,
    };
  }

  const rows = await db
    .select({
      sub: subscriptions,
      plan: plans,
    })
    .from(subscriptions)
    .innerJoin(plans, eq(subscriptions.planId, plans.id))
    .where(eq(subscriptions.organizationId, organizationId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return {
      allowed: false,
      reason: "no_subscription",
      minutesRemaining: 0,
      monthlyMinutes: 0,
      minutesUsed: 0,
    };
  }

  const { sub, plan } = row;
  if (sub.status !== "active" && sub.status !== "trialing") {
    return {
      allowed: false,
      reason: "subscription_inactive",
      minutesRemaining: 0,
      monthlyMinutes: plan.monthlyMinutes,
      minutesUsed: sub.minutesUsed,
      subscriptionStatus: sub.status,
    };
  }

  const remaining = Math.max(0, plan.monthlyMinutes - sub.minutesUsed);
  if (remaining <= 0) {
    return {
      allowed: false,
      reason: "quota_exceeded",
      minutesRemaining: 0,
      monthlyMinutes: plan.monthlyMinutes,
      minutesUsed: sub.minutesUsed,
      subscriptionStatus: sub.status,
    };
  }

  return {
    allowed: true,
    minutesRemaining: remaining,
    monthlyMinutes: plan.monthlyMinutes,
    minutesUsed: sub.minutesUsed,
    subscriptionStatus: sub.status,
  };
}

export async function recordCallMinutesUsage(
  db: SuriDatabase,
  organizationId: string,
  durationSeconds: number,
): Promise<{ billedMinutes: number; totalMinutesUsed: number }> {
  const billedMinutes = durationSeconds <= 0 ? 0 : Math.max(1, Math.ceil(durationSeconds / 60));
  if (billedMinutes === 0) {
    return { billedMinutes: 0, totalMinutesUsed: 0 };
  }

  const updated = await db
    .update(subscriptions)
    .set({
      minutesUsed: sql`${subscriptions.minutesUsed} + ${billedMinutes}`,
      updatedAt: new Date(),
    })
    .where(eq(subscriptions.organizationId, organizationId))
    .returning();

  const sub = updated[0];
  if (!sub) return { billedMinutes, totalMinutesUsed: 0 };

  const [planRow, orgRow] = await Promise.all([
    db.select().from(plans).where(eq(plans.id, sub.planId)).limit(1),
    db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1),
  ]);

  const plan = planRow[0];
  const org = orgRow[0];
  if (plan && plan.monthlyMinutes > 0) {
    const pct = (sub.minutesUsed / plan.monthlyMinutes) * 100;
    const recipient = org?.billingEmail ?? "owner@organization";

    if (pct >= 100 && !sub.alert100Sent) {
      await db
        .update(subscriptions)
        .set({ alert100Sent: true })
        .where(eq(subscriptions.id, sub.id));
      await db.insert(alerts).values({
        organizationId,
        type: "LOW_QUOTA",
        channel: "EMAIL",
        recipient,
        payload: {
          thresholdPercent: 100,
          minutesUsed: sub.minutesUsed,
          monthlyMinutes: plan.monthlyMinutes,
        },
      });
    } else if (pct >= 80 && !sub.alert80Sent) {
      await db.update(subscriptions).set({ alert80Sent: true }).where(eq(subscriptions.id, sub.id));
      await db.insert(alerts).values({
        organizationId,
        type: "LOW_QUOTA",
        channel: "EMAIL",
        recipient,
        payload: {
          thresholdPercent: 80,
          minutesUsed: sub.minutesUsed,
          monthlyMinutes: plan.monthlyMinutes,
        },
      });
    }
  }

  return { billedMinutes, totalMinutesUsed: sub.minutesUsed };
}
