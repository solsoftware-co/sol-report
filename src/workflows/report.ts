import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { withLogScope } from "../lib/log-context.js";
import { logger } from "../lib/logger.js";
import type { Occurrence } from "../scheduler/due-occurrences.js";
import type { Env } from "../types/index.js";
import { recheckReport } from "./recheck.js";

// One instance per report occurrence, created by the daily scheduler with
// ID "<reportId>_<occurrence>". It sleeps until the send time, then (from
// phase 3 on) builds and sends the report
// (sol-brain/sol-report/02-architecture.md, "Workflow: steps").
//
// Phase 2: sleep, re-check, and log. Nothing is fetched or sent yet.
export type ReportParams = Omit<Occurrence, "instanceId"> & {
  /** The tick's trace, kept for every log line of this run. */
  traceId: string;
};

export class ReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<void> {
    const params = event.payload;
    const scope = { environment: this.env.ENVIRONMENT, traceId: params.traceId, analyticsReportId: params.analyticsReportId };

    // Deterministic outside steps: the send time comes from the params, not the clock.
    await step.sleepUntil("wait until send time", new Date(params.sendAt));

    // A step's callback runs in a fresh async context, so it re-enters the log scope.
    const check = await step.do("re-check report", () => withLogScope(scope, () => recheckReport(this.env, params)));

    withLogScope(scope, () => {
      if (!check.send) {
        logger.info("report not sent", { reason: check.reason, occurrence: params.occurrence });
        return;
      }
      logger.info("would build and send report (not implemented yet)", {
        occurrence: params.occurrence,
        sendAt: params.sendAt,
        lookback: params.lookback,
      });
    });
  }
}
