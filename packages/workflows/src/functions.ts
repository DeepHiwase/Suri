import { inngest } from "./client";
import {
  runBulkCancelFanOut,
  runCalendarSync,
  runDealerNoteResummary,
  runDueFollowUps,
  runPostCallIntelligence,
  runPromptSync,
  type WorkflowDeps,
} from "./handlers";

export function createWorkflowFunctions(deps: WorkflowDeps) {
  const postCallIntelligenceFn = inngest.createFunction(
    { id: "post-call-intelligence", retries: 3 },
    { event: "suri/call.ended" },
    async ({ event, step }) => {
      return step.run("extract-and-upsert-crm", async () =>
        runPostCallIntelligence(deps, event.data),
      );
    },
  );

  const outboundFollowUpCronFn = inngest.createFunction(
    { id: "outbound-follow-up-scheduler" },
    { cron: "*/15 * * * *" },
    async ({ step }) => {
      return step.run("dispatch-due-follow-ups", async () => runDueFollowUps(deps));
    },
  );

  const bulkCancelFanOutFn = inngest.createFunction(
    { id: "bulk-cancel-fan-out", retries: 2 },
    { event: "suri/appointments.bulk-cancelled" },
    async ({ event, step }) => {
      return step.run("sync-and-notify-customers", async () =>
        runBulkCancelFanOut(deps, event.data),
      );
    },
  );

  const calendarSyncFn = inngest.createFunction(
    { id: "calendar-two-way-sync", retries: 3 },
    { event: "suri/calendar.sync" },
    async ({ event, step }) => {
      return step.run("sync-calendar-provider", async () => runCalendarSync(deps, event.data));
    },
  );

  const promptSyncFn = inngest.createFunction(
    { id: "dynamic-prompt-sync", retries: 2 },
    { event: "suri/prompt.sync" },
    async ({ event, step }) => {
      return step.run("compile-and-push-agent-prompts", async () =>
        runPromptSync(deps, event.data.locationId),
      );
    },
  );

  const dealerNoteResummaryFn = inngest.createFunction(
    { id: "dealer-note-resummary", retries: 2 },
    { event: "suri/dealer-note.added" },
    async ({ event, step }) => {
      return step.run("merge-dealer-note-into-summary", async () =>
        runDealerNoteResummary(deps, event.data.customerId),
      );
    },
  );

  return [
    postCallIntelligenceFn,
    outboundFollowUpCronFn,
    bulkCancelFanOutFn,
    calendarSyncFn,
    promptSyncFn,
    dealerNoteResummaryFn,
  ];
}
