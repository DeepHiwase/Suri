import { describe, expect, test } from "bun:test";
import {
  buildVoiceError,
  buildVoiceSuccess,
  computeSlotTimes,
  findAlternativeSlots,
  isWithinShowroomHours,
  normalizePhone,
  parseShowroomDateTime,
  slotsOverlap,
  VOICE_ERROR_CODES,
} from "./index";

describe("normalizePhone", () => {
  test("normalizes 10-digit Indian mobile numbers", () => {
    const res = normalizePhone("9876543210");
    expect(res.valid).toBe(true);
    expect(res.e164).toBe("+919876543210");
    expect(res.national10).toBe("9876543210");
    expect(res.countryCode).toBe("+91");
  });

  test("normalizes spaced/dashed +91 and leading 0 numbers", () => {
    expect(normalizePhone("+91 98765-43210").e164).toBe("+919876543210");
    expect(normalizePhone("09876543210").e164).toBe("+919876543210");
    expect(normalizePhone("919876543210").e164).toBe("+919876543210");
  });

  test("rejects invalid Indian mobile numbers", () => {
    expect(normalizePhone("1234567890").valid).toBe(false);
    expect(normalizePhone("98765").valid).toBe(false);
    expect(normalizePhone("").valid).toBe(false);
  });

  test("accepts international E.164 numbers", () => {
    const res = normalizePhone("+14155552671");
    expect(res.valid).toBe(true);
    expect(res.e164).toBe("+14155552671");
  });
});

describe("showroom datetime and slot math", () => {
  test("parses Asia/Kolkata date/time accurately", () => {
    const dt = parseShowroomDateTime("2026-12-24", "10:00", "Asia/Kolkata");
    expect(dt).not.toBeNull();
    // 10:00 IST is 04:30 UTC
    expect(dt!.toISOString()).toBe("2026-12-24T04:30:00.000Z");
  });

  test("rejects invalid calendar dates like Feb 30", () => {
    expect(parseShowroomDateTime("2026-02-30", "10:00", "Asia/Kolkata")).toBeNull();
  });

  test("enforces showroom open/close bounds including duration", () => {
    const startOk = parseShowroomDateTime("2026-12-24", "17:15", "Asia/Kolkata")!;
    const slotOk = computeSlotTimes(startOk, 45, 15);
    expect(
      isWithinShowroomHours(slotOk.startAt, slotOk.endAt, "10:00", "18:00", "Asia/Kolkata"),
    ).toBe(true);

    const startLate = parseShowroomDateTime("2026-12-24", "17:30", "Asia/Kolkata")!;
    const slotLate = computeSlotTimes(startLate, 45, 15);
    expect(
      isWithinShowroomHours(slotLate.startAt, slotLate.endAt, "10:00", "18:00", "Asia/Kolkata"),
    ).toBe(false);
  });

  test("detects overlapping buffered slots and suggests up to 3 alternates", () => {
    const requestedStart = parseShowroomDateTime("2026-12-24", "11:00", "Asia/Kolkata")!;
    const busy = computeSlotTimes(requestedStart, 45, 15);
    const conflicting = parseShowroomDateTime("2026-12-24", "11:30", "Asia/Kolkata")!;
    const conflictingSlot = computeSlotTimes(conflicting, 45, 15);

    expect(
      slotsOverlap(
        busy.startAt,
        busy.blockedUntil,
        conflictingSlot.startAt,
        conflictingSlot.blockedUntil,
      ),
    ).toBe(true);

    const alternates = findAlternativeSlots({
      requestedDate: "2026-12-24",
      requestedStart,
      now: parseShowroomDateTime("2026-12-24", "09:00", "Asia/Kolkata")!,
      openTime: "10:00",
      closeTime: "18:00",
      slotDurationMin: 45,
      bufferMin: 15,
      timeZone: "Asia/Kolkata",
      busySlots: [{ startAt: busy.startAt, blockedUntil: busy.blockedUntil }],
      limit: 3,
    });

    expect(alternates.length).toBe(3);
    expect(alternates.some((a) => a.time === "11:00" || a.time === "11:30")).toBe(false);
  });
});

describe("voice contract", () => {
  test("never emits a status field on success or error payloads", () => {
    const ok = buildVoiceSuccess({
      action: "book_appointment",
      message: "Booked",
      spoken_message: "Your appointment is booked.",
      flags: { booked: true, available: false },
      data: { enquiry_id: "123" },
    });
    expect("status" in ok).toBe(false);
    expect(ok.error_code).toBeNull();

    const err = buildVoiceError({
      action: "book_appointment",
      error_code: VOICE_ERROR_CODES.SLOT_UNAVAILABLE,
      message: "Slot taken",
      spoken_message: "Sorry, that slot is taken.",
      flags: { booked: false, available: false },
    });
    expect("status" in err).toBe(false);
    expect(err.success).toBe(false);
  });
});
