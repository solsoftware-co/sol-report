import { getActiveClient, getAnalyticsReport, SolApiNotFoundError, type AnalyticsReport, type SolApiConfig } from "../lib/sol-api.js";
import type { ReportParams } from "./report.js";

/** On `send: true`, the report as it is now: the later steps use its site, not the tick's copy. */
export type RecheckResult = { send: true; report: AnalyticsReport } | { send: false; reason: string };

/**
 * Run after the Workflow wakes, since it may have slept for days: is this
 * send still wanted? The report must still exist and be enabled, with the
 * schedule it was scheduled under; the client must still be active; and the
 * occurrence mustn't already be recorded as sent (last_run_at).
 *
 * A changed cron or timezone stops the send: the next tick schedules the new
 * one, and sending the old one too could send twice in a day.
 */
export async function recheckReport(config: SolApiConfig, params: ReportParams): Promise<RecheckResult> {
  let report;
  try {
    report = await getAnalyticsReport(config, params.clientId, params.analyticsReportId);
  } catch (err) {
    if (err instanceof SolApiNotFoundError) return { send: false, reason: "report no longer exists" };
    throw err;
  }
  if (!report.enabled) return { send: false, reason: "report is disabled" };
  if (report.cron !== params.cron || report.clientTimezone !== params.timezone) {
    return { send: false, reason: "report's schedule changed since it was scheduled" };
  }
  if (report.lastRunAt && new Date(report.lastRunAt).getTime() >= new Date(params.occurrence).getTime()) {
    return { send: false, reason: "occurrence already sent" };
  }

  try {
    await getActiveClient(config, params.clientId);
  } catch (err) {
    if (err instanceof SolApiNotFoundError) return { send: false, reason: "client is inactive or gone" };
    throw err;
  }
  return { send: true, report };
}
