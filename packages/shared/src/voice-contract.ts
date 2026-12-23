import { z } from "zod";
import { VOICE_ERROR_CODES, type VoiceErrorCode } from "./constants";

export type VoiceAction =
  | "customer_lookup"
  | "get_car_catalog"
  | "check_availability"
  | "book_appointment"
  | "cancel_appointment"
  | "reschedule_appointment";

/**
 * Standardized Voice Tool Response Contract.
 * NOTE: Never include a `status` key on this payload (per Suri / sarvamji voice contract).
 */
export interface VoiceToolResponse<
  TData extends Record<string, unknown> = Record<string, unknown>,
> {
  action: VoiceAction;
  success: boolean;
  error_code: VoiceErrorCode | null;
  message: string;
  spoken_message: string;
  data: TData;
  available?: boolean;
  booked?: boolean;
  found?: boolean;
  cancelled?: boolean;
  already_cancelled?: boolean;
  rescheduled?: boolean;
}

export function buildVoiceSuccess<TData extends Record<string, unknown>>(params: {
  action: VoiceAction;
  message: string;
  spoken_message: string;
  data?: TData;
  flags?: Partial<
    Pick<
      VoiceToolResponse,
      "available" | "booked" | "found" | "cancelled" | "already_cancelled" | "rescheduled"
    >
  >;
}): VoiceToolResponse<TData> {
  return {
    action: params.action,
    success: true,
    error_code: null,
    ...params.flags,
    message: params.message,
    spoken_message: params.spoken_message,
    data: (params.data ?? {}) as TData,
  };
}

export function buildVoiceError<
  TData extends Record<string, unknown> = Record<string, unknown>,
>(params: {
  action: VoiceAction;
  error_code: VoiceErrorCode;
  message: string;
  spoken_message: string;
  data?: TData;
  flags?: Partial<
    Pick<
      VoiceToolResponse,
      "available" | "booked" | "found" | "cancelled" | "already_cancelled" | "rescheduled"
    >
  >;
}): VoiceToolResponse<TData> {
  return {
    action: params.action,
    success: false,
    error_code: params.error_code,
    ...params.flags,
    message: params.message,
    spoken_message: params.spoken_message,
    data: (params.data ?? {}) as TData,
  };
}

export const customerLookupSchema = z.object({
  phone: z.string().min(1, "phone is required"),
});

export const getCarCatalogSchema = z.object({
  car_model: z.string().optional(),
  only_test_drive: z.boolean().optional(),
});

export const checkAvailabilitySchema = z.object({
  customer_name: z.string().min(1, "customer_name is required"),
  phone: z.string().min(1, "phone is required"),
  car_model: z.string().min(1, "car_model is required"),
  requested_date: z.string().min(1, "requested_date is required"),
  requested_time: z.string().min(1, "requested_time is required"),
});

export const bookAppointmentSchema = checkAvailabilitySchema.extend({
  source: z.string().optional(),
});

export const cancelAppointmentSchema = z.object({
  phone: z.string().min(1, "phone is required"),
  enquiry_id: z.string().uuid().optional(),
  calendar_event_id: z.string().min(1).optional(),
});

export const rescheduleAppointmentSchema = z.object({
  phone: z.string().min(1, "phone is required"),
  enquiry_id: z.string().uuid().optional(),
  calendar_event_id: z.string().min(1).optional(),
  requested_date: z.string().min(1, "requested_date is required"),
  requested_time: z.string().min(1, "requested_time is required"),
});

export function formatMissingFieldsError(action: VoiceAction, requiredFields: string[]) {
  return buildVoiceError({
    action,
    error_code: VOICE_ERROR_CODES.MISSING_REQUIRED_FIELDS,
    message: `Missing required fields: ${requiredFields.join(", ")}.`,
    spoken_message: "I need a few more details before I can process that request.",
    data: { required_fields: requiredFields },
  });
}
