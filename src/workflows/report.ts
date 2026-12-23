import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { GoogleApiError } from "../lib/google-auth.js";
import { withLogScope } from "../lib/log-context.js";
import { logger } from "../lib/logger.js";
import { resolvePeriod } from "../report/periods.js";
import type { Occurrence } from "../scheduler/due-occurrences.js";
import type { Env } from "../types/index.js";
import { fetchAnalytics } from "./fetch-analytics.js";
import { recheckReport } from "./recheck.js";

// One instance per report occurrence, created by the daily scheduler with
// ID "<reportId>_<occurrence>". It sleeps until the send time, then builds
// and sends the report (sol-brain/sol-report/02-architecture.md, "Workflow:
// steps").
//
// So far (phase 3): sleep, re-check, resolve the period, fetch GA4, and log
// a summary. Nothing is built or sent yet.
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
    if (!check.send) {
      withLogScope(scope, () => logger.info("report not sent", { reason: check.reason, occurrence: params.occurrence }));
      return;
    }

    // Pure (from the params alone), so it's safe outside a step: every
    // replay computes the same ranges.
    const period = resolvePeriod(params.lookback, params.occurrence, params.timezone);

    const analytics = await step.do(
      "fetch GA4",
      { retries: { limit: 3, delay: "1 minute", backoff: "exponential" }, timeout: "2 minutes" },
      () =>
        withLogScope(scope, async () => {
          try {
            return await fetchAnalytics(this.env, check.report, period);
          } catch (err) {
            // A settings problem (no access, wrong property, bad key) won't
            // fix itself: fail now, with the reason, instead of retrying.
            if (err instanceof GoogleApiError && err.permanent) throw new NonRetryableError(err.readableReason);
            throw err;
          }
        })
    );

    withLogScope(scope, () => {
      if (analytics.status === "skipped") {
        logger.warn("report skipped", { reason: analytics.reason, occurrence: params.occurrence });
        return;
      }
      const { data } = analytics;
      logger.info("fetched GA4 (building and sending not implemented yet)", {
        occurrence: params.occurrence,
        lookback: params.lookback,
        current: data.period.current,
        totals: data.totals,
        days: data.daily.length,
        topSources: data.topSources.length,
        topPages: data.topPages.length,
        priorPeriods: data.prior.length,
        ...(data.priorError ? { priorError: data.priorError } : {}),
      });
    });
  }
}
