import { Inngest } from "inngest";
import type { CallType, VoiceProviderName } from "@suri/shared";

export interface SuriWorkflowEvents {
  "suri/call.ended": {
    data: {
      provider: VoiceProviderName;
      providerCallId: string;
      locationId: string;
      customerPhone: string;
      customerName?: string;
      callType: CallType;
      durationSeconds: number;
      rawTranscript: string;
      metadata?: Record<string, unknown>;
    };
  };
  "suri/follow-up.dispatch": {
    data: {
      followUpId: string;
    };
  };
  "suri/appointments.bulk-cancelled": {
    data: {
      locationId: string;
      enquiryIds: string[];
      followUpIds: string[];
    };
  };
  "suri/calendar.sync": {
    data: {
      operation: "create" | "update" | "delete";
      enquiryId: string;
      locationId: string;
      externalCalendarEventId?: string | null;
    };
  };
  "suri/prompt.sync": {
    data: {
      locationId: string;
    };
  };
  "suri/dealer-note.added": {
    data: {
      customerId: string;
      noteId: string;
    };
  };
}

export function createInngestClient() {
  return new Inngest({
    id: "suri-platform",
    eventKey: process.env.INNGEST_EVENT_KEY,
  });
}

export const inngest = createInngestClient();
