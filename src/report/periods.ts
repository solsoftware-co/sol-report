import { localDate, toDateStr } from "../scheduler/business-days.js";
import type { Lookback } from "../scheduler/due-occurrences.js";

// What each lookback covers (decided 2026-12-23):
// sol-brain/sol-report/decisions/decision-lookback-periods.md.
//
// Every range is in the client's local calendar and comes from the report's
// scheduled OCCURRENCE date, never the actual send date: a report due
// Saturday and rolled to Monday covers the same period.

/** An inclusive range of local calendar dates, as GA4 takes them (YYYY-MM-DD). */
export interface DateRange {
  start: string;
  end: string;
}

export interface ResolvedPeriod {
  lookback: Lookback;
  current: DateRange;
  /** The 3 periods before `current`, of the same kind, oldest first. */
  prior: DateRange[];
  /** Rows to fetch for the top-sources and top-pages sections. */
  limits: { sources: number; pages: number };
}

const PRIOR_PERIODS = 3;

// The old service's limits (weekly 5/5, monthly-or-longer 10/20); the short
// new preset takes the weekly ones, the long one the monthly ones.
export const LOOKBACK_LIMITS: Record<Lookback, { sources: number; pages: number }> = {
  last_week: { sources: 5, pages: 5 },
  last_7_days: { sources: 5, pages: 5 },
  last_month: { sources: 10, pages: 20 },
  last_28_days: { sources: 10, pages: 20 },
};

function addDays(date: Date, days: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));
}

function range(start: Date, end: Date): DateRange {
  return { start: toDateStr(start), end: toDateStr(end) };
}

/** The Mon–Sun week starting `monday`, shifted `weeksBack` weeks. */
function week(monday: Date, weeksBack: number): DateRange {
  const start = addDays(monday, -7 * weeksBack);
  return range(start, addDays(start, 6));
}

/** The calendar month containing `date`, shifted `monthsBack` months. */
function month(date: Date, monthsBack: number): DateRange {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() - monthsBack;
  // Day 0 of the next month is the last day of this one.
  return range(new Date(Date.UTC(y, m, 1)), new Date(Date.UTC(y, m + 1, 0)));
}

/** The `days` days ending on `end`, shifted back by whole blocks of `days`. */
function block(end: Date, days: number, blocksBack: number): DateRange {
  const blockEnd = addDays(end, -days * blocksBack);
  return range(addDays(blockEnd, -(days - 1)), blockEnd);
}

/** Builds [current, ...prior oldest-first] from a function of "how many periods back". */
function withPrior(lookback: Lookback, periodsBack: (n: number) => DateRange): ResolvedPeriod {
  const prior: DateRange[] = [];
  for (let n = PRIOR_PERIODS; n >= 1; n--) prior.push(periodsBack(n));
  return { lookback, current: periodsBack(0), prior, limits: LOOKBACK_LIMITS[lookback] };
}

/**
 * The date ranges a report covers, from its scheduled occurrence (an ISO
 * instant) in the client's timezone. Pure: no clock.
 */
export function resolvePeriod(lookback: Lookback, occurrence: string, timezone: string): ResolvedPeriod {
  const today = localDate(new Date(occurrence), timezone);

  switch (lookback) {
    case "last_week": {
      // The most recent COMPLETE Mon–Sun week: the one before the week
      // containing the occurrence date. On the usual Tuesday run that's
      // "today − 8 days" to "today − 2 days", same as the old service.
      const daysSinceMonday = (today.getUTCDay() + 6) % 7;
      const lastMonday = addDays(today, -daysSinceMonday - 7);
      return withPrior(lookback, (n) => week(lastMonday, n));
    }
    case "last_month":
      // The previous calendar month; prior periods are the calendar months
      // before it (the old service went back the same number of DAYS instead).
      return withPrior(lookback, (n) => month(today, n + 1));
    case "last_7_days":
      return withPrior(lookback, (n) => block(addDays(today, -1), 7, n));
    case "last_28_days":
      return withPrior(lookback, (n) => block(addDays(today, -1), 28, n));
  }
}
