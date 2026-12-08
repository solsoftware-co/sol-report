import { parseEnvironment } from "../lib/environment.js";
import { withLogScope } from "../lib/log-context.js";
import { logger } from "../lib/logger.js";
import { listDueCandidateReports } from "../lib/sol-api.js";
import type { Env } from "../types/index.js";
import type { ReportParams } from "../workflows/report.js";
import { dueOccurrences, type Occurrence } from "./due-occurrences.js";

/** What a tick did, for its closing log line and the tests. */
export interface TickResult {
  reports: number;
  invalid: number;
  created: number;
  alreadyScheduled: number;
  failed: number;
}

// The daily 00:00 UTC tick: finds every report occurrence due in
// [scheduledTime, scheduledTime + 24h) and starts one ReportWorkflow per
// occurrence, which sleeps until the send time.
//
// Throws (so the cron run shows as failed) if sol-api can't be read or any
// Workflow couldn't be created. A report that fails re-validation is logged
// and skipped instead: one bad row mustn't cost every other client a report.
export async function runTick(
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env
): Promise<TickResult> {
  const traceId = crypto.randomUUID();
  return withLogScope({ environment: env.ENVIRONMENT, traceId }, async () => {
    // Fail fast on a misconfigured ENVIRONMENT, same as every request in the
    // other services.
    parseEnvironment(env.ENVIRONMENT);

    // The window starts at the tick's scheduled time, not "now", so a tick
    // that starts late doesn't shift it.
    const windowStart = new Date(controller.scheduledTime);
    logger.info("scheduler tick", { cron: controller.cron, windowStart: windowStart.toISOString() });

    const reports = await listDueCandidateReports(env);
    const { occurrences, invalid } = dueOccurrences(reports, windowStart);

    for (const bad of invalid) {
      withLogScope({ analyticsReportId: bad.analyticsReportId }, () =>
        logger.warn("skipped invalid report", { clientId: bad.clientId, reason: bad.reason })
      );
    }

    const result: TickResult = { reports: reports.length, invalid: invalid.length, created: 0, alreadyScheduled: 0, failed: 0 };
    for (const occurrence of occurrences) {
      const outcome = await startWorkflow(env, occurrence, traceId);
      if (outcome === "created") result.created++;
      else if (outcome === "already_scheduled") result.alreadyScheduled++;
      else result.failed++;
    }

    logger.info("scheduler tick done", { windowStart: windowStart.toISOString(), ...result });
    if (result.failed > 0) {
      throw new Error(`${result.failed} of ${occurrences.length} report workflows couldn't be started`);
    }
    return result;
  });
}

// One at a time rather than createBatch: a batch throws if any ID already
// exists, and an existing ID is the normal case on a retried tick.
async function startWorkflow(
  env: Env,
  occurrence: Occurrence,
  traceId: string
): Promise<"created" | "already_scheduled" | "failed"> {
  const { instanceId, ...rest } = occurrence;
  const params: ReportParams = { ...rest, traceId };
  return withLogScope({ analyticsReportId: occurrence.analyticsReportId }, async () => {
    try {
      await env.REPORT_WORKFLOW.create({ id: instanceId, params });
      logger.info("scheduled report", {
        clientId: occurrence.clientId,
        instanceId,
        occurrence: occurrence.occurrence,
        sendAt: occurrence.sendAt,
      });
      return "created";
    } catch (err) {
      // create() throws when the ID is taken. Rather than match the error
      // text, ask whether the instance exists.
      if (await instanceExists(env, instanceId)) {
        logger.info("report already scheduled", { clientId: occurrence.clientId, instanceId });
        return "already_scheduled";
      }
      logger.error("failed to schedule report", {
        clientId: occurrence.clientId,
        instanceId,
        errorMessage: (err as Error).message,
      });
      return "failed";
    }
  });
}

async function instanceExists(env: Env, instanceId: string): Promise<boolean> {
  try {
    await env.REPORT_WORKFLOW.get(instanceId);
    return true;
  } catch {
    return false;
  }
}
