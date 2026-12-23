const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})$/;

export interface SlotTimes {
  startAt: Date;
  endAt: Date;
  blockedUntil: Date;
}

export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  minutesSinceMidnight: number;
}

/**
 * Extracts calendar and clock parts of a UTC Date in the target IANA timezone.
 */
export function getLocalPartsInTimeZone(date: Date, timeZone: string): LocalDateTimeParts {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      map[part.type] = part.value;
    }
  }

  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);

  return {
    year,
    month,
    day,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

/**
 * Converts a local YYYY-MM-DD and HH:mm in a given IANA timezone into an exact UTC Date.
 */
export function parseShowroomDateTime(
  dateStr: string,
  timeStr: string,
  timeZone: string,
): Date | null {
  const dateMatch = DATE_RE.exec(dateStr.trim());
  const timeMatch = TIME_RE.exec(timeStr.trim());
  if (!dateMatch || !timeMatch) return null;

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  // Validate calendar date rollover (e.g. 2026-02-31 is invalid)
  const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, 0, 0));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }

  // Iteratively adjust UTC timestamp so its representation in `timeZone` matches desired wall clock
  let candidateMs = utcCheck.getTime();
  for (let i = 0; i < 3; i++) {
    const local = getLocalPartsInTimeZone(new Date(candidateMs), timeZone);
    const desiredWallMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const actualWallMs = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      0,
      0,
    );
    const diffMs = desiredWallMs - actualWallMs;
    if (diffMs === 0) break;
    candidateMs += diffMs;
  }

  const finalDate = new Date(candidateMs);
  const finalParts = getLocalPartsInTimeZone(finalDate, timeZone);
  if (
    finalParts.year !== year ||
    finalParts.month !== month ||
    finalParts.day !== day ||
    finalParts.hour !== hour ||
    finalParts.minute !== minute
  ) {
    return null;
  }

  return finalDate;
}

export function parseTimeToMinutes(timeStr: string): number | null {
  const match = TIME_RE.exec(timeStr.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

export function computeSlotTimes(
  startAt: Date,
  slotDurationMin: number,
  bufferMin: number,
): SlotTimes {
  const endAt = new Date(startAt.getTime() + slotDurationMin * 60_000);
  const blockedUntil = new Date(endAt.getTime() + bufferMin * 60_000);
  return { startAt, endAt, blockedUntil };
}

export function isWithinShowroomHours(
  startAt: Date,
  endAt: Date,
  openTime: string,
  closeTime: string,
  timeZone: string,
): boolean {
  const openMin = parseTimeToMinutes(openTime);
  const closeMin = parseTimeToMinutes(closeTime);
  if (openMin === null || closeMin === null) return false;

  const startParts = getLocalPartsInTimeZone(startAt, timeZone);
  const endParts = getLocalPartsInTimeZone(endAt, timeZone);

  // Appointment must start and finish on the same showroom day
  if (
    startParts.year !== endParts.year ||
    startParts.month !== endParts.month ||
    startParts.day !== endParts.day
  ) {
    return false;
  }

  return startParts.minutesSinceMidnight >= openMin && endParts.minutesSinceMidnight <= closeMin;
}

export function isShowroomOpenAt(
  date: Date,
  openTime: string,
  closeTime: string,
  timeZone: string,
): boolean {
  const openMin = parseTimeToMinutes(openTime);
  const closeMin = parseTimeToMinutes(closeTime);
  if (openMin === null || closeMin === null) return false;

  const parts = getLocalPartsInTimeZone(date, timeZone);
  return parts.minutesSinceMidnight >= openMin && parts.minutesSinceMidnight < closeMin;
}

export function formatTimeHHmm(date: Date, timeZone: string): string {
  const parts = getLocalPartsInTimeZone(date, timeZone);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

export function formatDateYYYYMMDD(date: Date, timeZone: string): string {
  const parts = getLocalPartsInTimeZone(date, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function formatShowroomTimeSpoken(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

export function slotsOverlap(
  aStart: Date,
  aBlockedUntil: Date,
  bStart: Date,
  bBlockedUntil: Date,
): boolean {
  return aStart.getTime() < bBlockedUntil.getTime() && bStart.getTime() < aBlockedUntil.getTime();
}

export interface ExistingSlotInterval {
  startAt: Date;
  blockedUntil: Date;
}

export interface AlternativeSlot {
  date: string;
  time: string;
  spokenTime: string;
  appointmentStart: string;
  appointmentEnd: string;
}

/**
 * Finds up to `limit` non-overlapping slots on the requested date (ordered by proximity to `requestedStart`).
 */
export function findAlternativeSlots(params: {
  requestedDate: string;
  requestedStart: Date;
  now: Date;
  openTime: string;
  closeTime: string;
  slotDurationMin: number;
  bufferMin: number;
  timeZone: string;
  busySlots: ExistingSlotInterval[];
  limit?: number;
}): AlternativeSlot[] {
  const {
    requestedDate,
    requestedStart,
    now,
    openTime,
    closeTime,
    slotDurationMin,
    bufferMin,
    timeZone,
    busySlots,
    limit = 3,
  } = params;

  const openMin = parseTimeToMinutes(openTime);
  const closeMin = parseTimeToMinutes(closeTime);
  if (openMin === null || closeMin === null) return [];

  const stepMin = 30;
  const candidates: Array<{ diffMs: number; slot: AlternativeSlot }> = [];

  for (let mins = openMin; mins + slotDurationMin <= closeMin; mins += stepMin) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const timeStr = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    const startAt = parseShowroomDateTime(requestedDate, timeStr, timeZone);
    if (!startAt) continue;

    // Must be in the future and not equal to the requested slot
    if (startAt.getTime() <= now.getTime()) continue;
    if (startAt.getTime() === requestedStart.getTime()) continue;

    const { endAt, blockedUntil } = computeSlotTimes(startAt, slotDurationMin, bufferMin);
    if (!isWithinShowroomHours(startAt, endAt, openTime, closeTime, timeZone)) continue;

    const hasConflict = busySlots.some((busy) =>
      slotsOverlap(startAt, blockedUntil, busy.startAt, busy.blockedUntil),
    );
    if (hasConflict) continue;

    candidates.push({
      diffMs: Math.abs(startAt.getTime() - requestedStart.getTime()),
      slot: {
        date: requestedDate,
        time: timeStr,
        spokenTime: formatShowroomTimeSpoken(startAt, timeZone),
        appointmentStart: startAt.toISOString(),
        appointmentEnd: endAt.toISOString(),
      },
    });
  }

  candidates.sort((a, b) => a.diffMs - b.diffMs);
  return candidates.slice(0, limit).map((c) => c.slot);
}
