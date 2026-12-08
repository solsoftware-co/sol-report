import { reportCron } from "../lib/cron.js";

// Weekend and holiday sends move to the next business day at the same local
// time, for every report (decided 2026-12-08: no per-report setting). Decision
// note: sol-brain/sol-report/decisions/decision-business-day-rule.md.
//
// The holiday calendar is ported AS IS from the old service
// (sol-notificaiton-service/src/utils/business-days.ts): the 11 US federal
// holidays plus New Year's Eve, Christmas Eve and Dec 26, on observed dates
// (Saturday -> Friday, Sunday -> Monday). Don't add or remove days here
// without deciding it first: cutover should change nothing for clients.

export function toDateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** True if `date` (a UTC-midnight calendar date) is Mon–Fri and not a holiday. */
export function isNonHolidayWeekday(date: Date): boolean {
  const dow = date.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const holidays = getUSFederalHolidays(date.getUTCFullYear());
  return !holidays.has(toDateStr(date));
}

function nthWeekdayOfMonth(year: number, month: number, n: number, dow: number): Date {
  const firstOfMonth = new Date(Date.UTC(year, month, 1));
  const firstDow = firstOfMonth.getUTCDay();
  const offset = (dow - firstDow + 7) % 7;
  return new Date(Date.UTC(year, month, 1 + offset + (n - 1) * 7));
}

function lastWeekdayOfMonth(year: number, month: number, dow: number): Date {
  const lastOfMonth = new Date(Date.UTC(year, month + 1, 0));
  const lastDow = lastOfMonth.getUTCDay();
  const offset = (lastDow - dow + 7) % 7;
  return new Date(Date.UTC(year, month, lastOfMonth.getUTCDate() - offset));
}

function observedDate(year: number, month: number, day: number): Date {
  const d = new Date(Date.UTC(year, month, day));
  const dow = d.getUTCDay();
  if (dow === 6) return new Date(Date.UTC(year, month, day - 1)); // Saturday -> Friday
  if (dow === 0) return new Date(Date.UTC(year, month, day + 1)); // Sunday -> Monday
  return d;
}

/** YYYY-MM-DD of every holiday in `year`, on its observed date. */
export function getUSFederalHolidays(year: number): Set<string> {
  const dates: Date[] = [
    observedDate(year, 11, 31), // New Year's Eve — Dec 31
    observedDate(year, 0, 1), // New Year's Day — Jan 1
    nthWeekdayOfMonth(year, 0, 3, 1), // MLK Day — 3rd Monday of Jan
    nthWeekdayOfMonth(year, 1, 3, 1), // Presidents' Day — 3rd Monday of Feb
    lastWeekdayOfMonth(year, 4, 1), // Memorial Day — last Monday of May
    observedDate(year, 5, 19), // Juneteenth — Jun 19
    observedDate(year, 6, 4), // Independence Day — Jul 4
    nthWeekdayOfMonth(year, 8, 1, 1), // Labor Day — 1st Monday of Sep
    nthWeekdayOfMonth(year, 9, 2, 1), // Columbus Day — 2nd Monday of Oct
    observedDate(year, 10, 11), // Veterans Day — Nov 11
    nthWeekdayOfMonth(year, 10, 4, 4), // Thanksgiving — 4th Thursday of Nov
    observedDate(year, 11, 24), // Christmas Eve — Dec 24
    observedDate(year, 11, 25), // Christmas Day — Dec 25
    observedDate(year, 11, 26), // Day after Christmas — Dec 26
  ];
  return new Set(dates.map(toDateStr));
}

/** The calendar date of `instant` in `timezone`, as a UTC-midnight Date. */
export function localDate(instant: Date, timezone: string): Date {
  // en-CA formats as YYYY-MM-DD.
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return new Date(`${ymd}T00:00:00Z`);
}

function localTime(instant: Date, timezone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { hour: get("hour"), minute: get("minute") };
}

/**
 * The send time for an occurrence: the occurrence itself on a business day
 * (in the client's local calendar), otherwise the next business day at the
 * same local time. Each candidate day comes from a daily cron at that local
 * time, so the result is DST-correct (09:00 stays 09:00 across a clock change).
 */
export function rollToBusinessDay(occurrence: Date, timezone: string): Date {
  if (isNonHolidayWeekday(localDate(occurrence, timezone))) return occurrence;

  const { hour, minute } = localTime(occurrence, timezone);
  const daily = reportCron(`${minute} ${hour} * * *`, timezone);
  let candidate = daily.nextRun(occurrence);
  // At most a long weekend plus Christmas; the bound only guards a bug.
  for (let i = 0; candidate && i < 14; i++) {
    if (isNonHolidayWeekday(localDate(candidate, timezone))) return candidate;
    candidate = daily.nextRun(candidate);
  }
  throw new Error(`No business day within 14 days of ${occurrence.toISOString()} (${timezone})`);
}
