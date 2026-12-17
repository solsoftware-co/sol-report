import { Cron } from "croner";

// An analytics report's cron. sol-api validates it with the same library,
// version and options (sol-api src/lib/cron.ts), so a cron means the same
// thing in both services: croner pinned to an exact version in package.json
// (bump both repos together), and these options. Decision note:
// sol-brain/sol-report/decisions/decision-cron-library.md.
//
// - mode "5-part": exactly five fields. A sixth field would otherwise be read
//   as seconds.
// - domAndDow false: when both day-of-month and day-of-week are restricted, a
//   day matching either fires (standard cron OR).
//
// Known behaviour, documented rather than worked around: a local time that
// doesn't exist (02:30 on the US spring-forward Sunday) fires at 03:00, and
// one that happens twice (01:30 on the fall-back Sunday) fires once.
export const CRON_OPTIONS = { mode: "5-part", domAndDow: false } as const;

// Fires at most once a day: minute and hour are single numbers. The other
// three fields take numbers and * , / - only. Same as sol-api's
// REPORT_CRON_SHAPE and its analytics_reports_cron_check.
export const REPORT_CRON_SHAPE =
  /^[0-5]?[0-9] ([01]?[0-9]|2[0-3]) [0-9*,/-]+ [0-9*,/-]+ [0-9*,/-]+$/;

/** A report's cron in its client's timezone. Throws on a bad cron or timezone. */
export function reportCron(cron: string, timezone: string): Cron {
  return new Cron(cron, { ...CRON_OPTIONS, timezone });
}

/**
 * Every run of `cron` in [start, end). Croner's nextRun is strictly after the
 * date it's given and works in whole seconds, so it starts one second early
 * to include a run exactly at `start`.
 */
export function runsBetween(cron: Cron, start: Date, end: Date): Date[] {
  const runs: Date[] = [];
  let next = cron.nextRun(new Date(start.getTime() - 1000));
  while (next && next.getTime() < end.getTime()) {
    if (next.getTime() >= start.getTime()) runs.push(next);
    next = cron.nextRun(next);
  }
  return runs;
}
