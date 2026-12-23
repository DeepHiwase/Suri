export const VOICE_ERROR_CODES = {
  UNAUTHORIZED: "unauthorized",
  MISSING_REQUIRED_FIELDS: "missing_required_fields",
  INVALID_PHONE: "invalid_phone",
  INVALID_DATE_TIME: "invalid_date_time",
  PAST_APPOINTMENT: "past_appointment",
  OUTSIDE_SHOWROOM_HOURS: "outside_showroom_hours",
  SLOT_UNAVAILABLE: "slot_unavailable",
  APPOINTMENT_NOT_FOUND: "appointment_not_found",
  RESCHEDULE_SLOT_UNAVAILABLE: "reschedule_slot_unavailable",
  QUOTA_EXCEEDED: "quota_exceeded",
  PROVIDER_UNAVAILABLE: "provider_unavailable",
  CALENDAR_SERVICE_ERROR: "calendar_service_error",
  INTERNAL_ERROR: "internal_error",
} as const;

export type VoiceErrorCode = (typeof VOICE_ERROR_CODES)[keyof typeof VOICE_ERROR_CODES];

export const ROLES = {
  SUPER_ADMIN: "super_admin",
  ORG_OWNER: "org_owner",
  ORG_ADMIN: "org_admin",
  DEALERSHIP_ADMIN: "dealership_admin",
  LOCATION_MANAGER: "location_manager",
  LOCATION_STAFF: "location_staff",
} as const;

export type SuriRole = (typeof ROLES)[keyof typeof ROLES];

export const VOICE_PROVIDERS = ["sarvam", "elevenlabs"] as const;
export type VoiceProviderName = (typeof VOICE_PROVIDERS)[number];

export const BILLING_PROVIDERS = ["razorpay", "stripe", "polar", "dodo"] as const;
export type BillingProviderName = (typeof BILLING_PROVIDERS)[number];

export const CALENDAR_PROVIDERS = ["google", "none"] as const;
export type CalendarProviderName = (typeof CALENDAR_PROVIDERS)[number];

export const TELEPHONY_PROVIDERS = ["sarvam", "exotel", "twilio", "google"] as const;
export type TelephonyProviderName = (typeof TELEPHONY_PROVIDERS)[number];

export const LEAD_STAGES = ["HOT", "WARM", "COLD"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const ENQUIRY_STATUSES = [
  "available",
  "booked",
  "cancelled",
  "rescheduled",
  "completed",
  "no_show",
] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export const CALL_TYPES = [
  "INBOUND",
  "OUTBOUND_REMINDER",
  "OUTBOUND_FOLLOWUP",
  "OUTBOUND_RESCHEDULE",
  "OUTBOUND_TEST",
] as const;
export type CallType = (typeof CALL_TYPES)[number];

export const FOLLOW_UP_REASONS = [
  "APPOINTMENT_REMINDER",
  "SHOWROOM_CANCELLED",
  "LEAD_FOLLOWUP",
  "NO_SHOW_RECOVERY",
] as const;
export type FollowUpReason = (typeof FOLLOW_UP_REASONS)[number];

export const FOLLOW_UP_STATUSES = [
  "PENDING",
  "IN_PROGRESS",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

export const SUBSCRIPTION_STATUSES = ["trialing", "active", "past_due", "canceled"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const ALERT_TYPES = [
  "HOT_LEAD",
  "LOW_QUOTA",
  "PROVIDER_FAILOVER",
  "PAYMENT_FAILED",
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const PROVIDER_HEALTH_STATUSES = ["HEALTHY", "DEGRADED", "DOWN"] as const;
export type ProviderHealthStatus = (typeof PROVIDER_HEALTH_STATUSES)[number];
