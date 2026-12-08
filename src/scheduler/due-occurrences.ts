import { REPORT_CRON_SHAPE, reportCron, runsBetween } from "../lib/cron.js";
import type { AnalyticsReport } from "../lib/sol-api.js";
import { rollToBusinessDay } from "./business-days.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// Matches sol-api's LOOKBACKS (analytics_reports_lookback_check).
export const LOOKBACKS = ["last_week", "last_month", "last_7_days", "last_28_days"] as const;
export type Lookback = (typeof LOOKBACKS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One send of one report, as the tick hands it to a ReportWorkflow. */
export interface Occurrence {
  analyticsReportId: string;
  clientId: string;
  /** When the cron fired (ISO). Everything is keyed on this: the instance ID, the lookback, and later the idempotency key. */
  occurrence: string;
  /** When to send (ISO): the occurrence, or the next business day at the same local time. */
  sendAt: string;
  timezone: string;
  /** The report's cron when scheduled; the Workflow's re-check stops the send if it changed. */
  cron: string;
  lookback: Lookback;
  /** The Workflow instance ID: report + occurrence, so a retried tick can't start the same send twice. */
  instanceId: string;
}

export interface InvalidReport {
  analyticsReportId: string;
  clientId: string;
  reason: string;
}

/**
 * Re-checks a report from sol-api before scheduling it. sol-api enforces the
 * same rules on write (SOL-56); this is a second line, so one bad row can't
 * fail the whole tick. Returns a reason, or null when it's usable.
 */
export function invalidReason(report: AnalyticsReport): string | null {
  if (typeof report.id !== "string" || !UUID.test(report.id)) return "id is not a UUID";
  if (typeof report.clientId !== "string" || report.clientId === "") return "clientId is missing";
  if (!(LOOKBACKS as readonly string[]).includes(report.lookback)) return `unknown lookback "${report.lookback}"`;
  if (typeof report.cron !== "string" || !REPORT_CRON_SHAPE.test(report.cron)) {
    return `cron "${report.cron}" can fire more than once a day or isn't 5 numeric fields`;
  }
  // Croner only checks the timezone when it computes a run, so nextRun() is
  // inside the try too.
  let next;
  try {
    next = reportCron(report.cron, report.clientTimezone).nextRun();
  } catch (err) {
    return `cron "${report.cron}" or timezone "${report.clientTimezone}" is invalid: ${(err as Error).message}`;
  }
  if (next === null) return `cron "${report.cron}" never fires`;
  return null;
}

/** e.g. 2026-12-08T15:00:00.000Z -> "202612081500". */
function compactUtc(d: Date): string {
  return d.toISOString().slice(0, 16).replace(/[-T:]/g, "");
}

/**
 * Workflow instance IDs: letters, digits, "-" and "_" only, at most 100
 * characters. "<report uuid>_<YYYYMMDDHHmm UTC>" is 49.
 */
export function instanceIdFor(reportId: string, occurrence: Date): string {
  return `${reportId.toLowerCase()}_${compactUtc(occurrence)}`;
}

/**
 * Every occurrence due in the tick's window [windowStart, windowStart + 24h):
 * each report's cron runs in its client's timezone that fall in the window,
 * with weekend/holiday sends rolled to the next business day.
 *
 * The windows of consecutive daily ticks tile time exactly, so every cron run
 * lands in exactly one tick. A rolled send keeps its original occurrence, so
 * a later tick never schedules it again. Pure: no I/O, no clock.
 */
export function dueOccurrences(
  reports: AnalyticsReport[],
  windowStart: Date
): { occurrences: Occurrence[]; invalid: InvalidReport[] } {
  const windowEnd = new Date(windowStart.getTime() + DAY_MS);
  const occurrences: Occurrence[] = [];
  const invalid: InvalidReport[] = [];

  for (const report of reports) {
    const reason = invalidReason(report);
    if (reason) {
      invalid.push({ analyticsReportId: String(report.id), clientId: String(report.clientId), reason });
      continue;
    }
    const cron = reportCron(report.cron, report.clientTimezone);
    for (const run of runsBetween(cron, windowStart, windowEnd)) {
      occurrences.push({
        analyticsReportId: report.id.toLowerCase(),
        clientId: report.clientId,
        occurrence: run.toISOString(),
        sendAt: rollToBusinessDay(run, report.clientTimezone).toISOString(),
        timezone: report.clientTimezone,
        cron: report.cron,
        lookback: report.lookback as Lookback,
        instanceId: instanceIdFor(report.id, run),
      });
    }
  }
  return { occurrences, invalid };
}
