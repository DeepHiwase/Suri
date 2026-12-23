import {
  executeBookAppointment,
  executeCancelAppointment,
  executeCheckAvailability,
  executeCustomerLookup,
  executeGetCarCatalog,
  executeRescheduleAppointment,
  type VoiceToolExecutionResult,
} from "@suri/core";
import { runCalendarSync } from "@suri/workflows";
import { Hono } from "hono";
import { requireLocationApiKey, type AppEnv } from "../middleware";

async function dispatchCalendarJobs(
  c: { get: (key: "deps") => AppEnv["Variables"]["deps"] },
  result: VoiceToolExecutionResult,
) {
  if (!result.calendarSyncJobs || result.calendarSyncJobs.length === 0) return;
  const deps = c.get("deps");

  for (const job of result.calendarSyncJobs) {
    if (deps.workflowDispatcher) {
      await deps.workflowDispatcher.send({
        name: "suri/calendar.sync",
        data: { ...job },
      });
    } else {
      await runCalendarSync({ db: deps.db, voiceRouter: deps.voiceRouter }, job);
    }
  }
}

async function parseJsonSafe(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return {};
  }
}

export function createVoiceToolRoutes() {
  const app = new Hono<AppEnv>();

  app.post("/customer-lookup", requireLocationApiKey("customer_lookup"), async (c) => {
    const { db } = c.get("deps");
    const locCtx = c.get("locationCtx");
    const body = await parseJsonSafe(c.req.raw);
    const res = await executeCustomerLookup(db, locCtx, body);
    return c.json(res.body, res.httpStatus as 200);
  });

  app.post("/get-car-catalog", requireLocationApiKey("get_car_catalog"), async (c) => {
    const { db } = c.get("deps");
    const locCtx = c.get("locationCtx");
    const body = await parseJsonSafe(c.req.raw);
    const res = await executeGetCarCatalog(db, locCtx, body);
    return c.json(res.body, res.httpStatus as 200);
  });

  app.post("/check-availability", requireLocationApiKey("check_availability"), async (c) => {
    const { db } = c.get("deps");
    const locCtx = c.get("locationCtx");
    const body = await parseJsonSafe(c.req.raw);
    const res = await executeCheckAvailability(db, locCtx, body);
    return c.json(res.body, res.httpStatus as 200);
  });

  app.post("/book-appointment", requireLocationApiKey("book_appointment"), async (c) => {
    const { db } = c.get("deps");
    const locCtx = c.get("locationCtx");
    const body = await parseJsonSafe(c.req.raw);
    const res = await executeBookAppointment(db, locCtx, body);
    await dispatchCalendarJobs(c, res);
    return c.json(res.body, res.httpStatus as 200);
  });

  app.post("/cancel-appointment", requireLocationApiKey("cancel_appointment"), async (c) => {
    const { db } = c.get("deps");
    const locCtx = c.get("locationCtx");
    const body = await parseJsonSafe(c.req.raw);
    const res = await executeCancelAppointment(db, locCtx, body);
    await dispatchCalendarJobs(c, res);
    return c.json(res.body, res.httpStatus as 200);
  });

  app.post(
    "/reschedule-appointment",
    requireLocationApiKey("reschedule_appointment"),
    async (c) => {
      const { db } = c.get("deps");
      const locCtx = c.get("locationCtx");
      const body = await parseJsonSafe(c.req.raw);
      const res = await executeRescheduleAppointment(db, locCtx, body);
      await dispatchCalendarJobs(c, res);
      return c.json(res.body, res.httpStatus as 200);
    },
  );

  return app;
}
