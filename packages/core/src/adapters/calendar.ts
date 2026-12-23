import type { CalendarProviderName } from "@suri/shared";

export interface CalendarEventInput {
  calendarId: string;
  summary: string;
  description: string;
  startAt: Date;
  endAt: Date;
  timeZone: string;
}

export interface CalendarSyncResult {
  synced: boolean;
  externalEventId?: string;
  errorMessage?: string;
}

export interface CalendarProviderAdapter {
  readonly name: CalendarProviderName;
  createEvent(
    input: CalendarEventInput,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult>;
  updateEvent(
    eventId: string,
    input: CalendarEventInput,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult>;
  deleteEvent(
    calendarId: string,
    eventId: string,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult>;
}

export class NoopCalendarAdapter implements CalendarProviderAdapter {
  readonly name: CalendarProviderName = "none";

  async createEvent(): Promise<CalendarSyncResult> {
    return { synced: true };
  }
  async updateEvent(_eventId: string): Promise<CalendarSyncResult> {
    return { synced: true };
  }
  async deleteEvent(): Promise<CalendarSyncResult> {
    return { synced: true };
  }
}

export class GoogleCalendarAdapter implements CalendarProviderAdapter {
  readonly name: CalendarProviderName = "google";

  constructor(
    private readonly fetchFn?: (input: string, init?: RequestInit) => Promise<Response>,
  ) {}

  private extractAccessToken(encryptedTokens?: string | null): string | null {
    if (!encryptedTokens) return null;
    try {
      const parsed = JSON.parse(encryptedTokens) as { access_token?: string };
      return parsed.access_token ?? null;
    } catch {
      return encryptedTokens;
    }
  }

  async createEvent(
    input: CalendarEventInput,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult> {
    const token = this.extractAccessToken(encryptedTokens);
    if (!token && !this.fetchFn) {
      return { synced: true, externalEventId: `gcal_sim_${crypto.randomUUID()}` };
    }

    const fetchImpl = this.fetchFn ?? fetch;
    const res = await fetchImpl(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.calendarId)}/events`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token ?? ""}`,
        },
        body: JSON.stringify({
          summary: input.summary,
          description: input.description,
          start: { dateTime: input.startAt.toISOString(), timeZone: input.timeZone },
          end: { dateTime: input.endAt.toISOString(), timeZone: input.timeZone },
        }),
      },
    );

    if (!res.ok) {
      return { synced: false, errorMessage: `Google Calendar HTTP ${res.status}` };
    }
    const json = (await res.json()) as { id?: string };
    return { synced: true, externalEventId: json.id };
  }

  async updateEvent(
    eventId: string,
    input: CalendarEventInput,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult> {
    const token = this.extractAccessToken(encryptedTokens);
    if (!token && !this.fetchFn) {
      return { synced: true, externalEventId: eventId };
    }

    const fetchImpl = this.fetchFn ?? fetch;
    const res = await fetchImpl(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token ?? ""}`,
        },
        body: JSON.stringify({
          summary: input.summary,
          description: input.description,
          start: { dateTime: input.startAt.toISOString(), timeZone: input.timeZone },
          end: { dateTime: input.endAt.toISOString(), timeZone: input.timeZone },
        }),
      },
    );

    if (!res.ok) {
      return { synced: false, errorMessage: `Google Calendar HTTP ${res.status}` };
    }
    return { synced: true, externalEventId: eventId };
  }

  async deleteEvent(
    calendarId: string,
    eventId: string,
    encryptedTokens?: string | null,
  ): Promise<CalendarSyncResult> {
    const token = this.extractAccessToken(encryptedTokens);
    if (!token && !this.fetchFn) {
      return { synced: true, externalEventId: eventId };
    }

    const fetchImpl = this.fetchFn ?? fetch;
    const res = await fetchImpl(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${token ?? ""}`,
        },
      },
    );

    if (!res.ok && res.status !== 404 && res.status !== 410) {
      return { synced: false, errorMessage: `Google Calendar HTTP ${res.status}` };
    }
    return { synced: true, externalEventId: eventId };
  }
}

export function getCalendarAdapter(provider: string): CalendarProviderAdapter {
  if (provider === "google") return new GoogleCalendarAdapter();
  return new NoopCalendarAdapter();
}
