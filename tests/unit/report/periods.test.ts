import { describe, it, expect } from "vitest";
import { resolvePeriod } from "../../../src/report/periods.js";

const CHI = "America/Chicago";

describe("resolvePeriod", () => {
  it("last_week on the usual Tuesday: last Mon–Sun, plus the 3 weeks before it", () => {
    const p = resolvePeriod("last_week", "2026-12-08T15:00:00.000Z", CHI); // Tue 8 Dec, 09:00 CST
    expect(p.current).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(p.prior).toEqual([
      { start: "2026-11-09", end: "2026-11-15" },
      { start: "2026-11-16", end: "2026-11-22" },
      { start: "2026-11-23", end: "2026-11-29" },
    ]);
    expect(p.limits).toEqual({ sources: 5, pages: 5 });
  });

  it("last_week is the most recent COMPLETE week, whatever the weekday", () => {
    expect(resolvePeriod("last_week", "2026-12-07T15:00:00.000Z", CHI).current).toEqual({ start: "2026-11-30", end: "2026-12-06" }); // Monday
    expect(resolvePeriod("last_week", "2026-12-06T15:00:00.000Z", CHI).current).toEqual({ start: "2026-11-23", end: "2026-11-29" }); // Sunday
    expect(resolvePeriod("last_week", "2026-12-12T15:00:00.000Z", CHI).current).toEqual({ start: "2026-11-30", end: "2026-12-06" }); // Saturday
  });

  it("uses the client's local date, not the UTC one", () => {
    // Tokyo Monday 08:00 is Sunday 23:00 UTC: Monday's "last week" is Nov 30 – Dec 6.
    expect(resolvePeriod("last_week", "2026-12-06T23:00:00.000Z", "Asia/Tokyo").current).toEqual({
      start: "2026-11-30",
      end: "2026-12-06",
    });
  });

  it("last_month: the previous calendar month, with the 3 months before it (across a year boundary)", () => {
    // Due Saturday 2 Jan 2027 (sent Monday the 4th): still December.
    const p = resolvePeriod("last_month", "2027-01-02T15:00:00.000Z", CHI);
    expect(p.current).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(p.prior).toEqual([
      { start: "2026-09-01", end: "2026-09-30" },
      { start: "2026-10-01", end: "2026-10-31" },
      { start: "2026-11-01", end: "2026-11-30" },
    ]);
    expect(p.limits).toEqual({ sources: 10, pages: 20 });
  });

  it("last_month handles February in a leap year", () => {
    expect(resolvePeriod("last_month", "2028-03-02T15:00:00.000Z", CHI).current).toEqual({ start: "2028-02-01", end: "2028-02-29" });
  });

  it("last_7_days: the 7 days ending yesterday, and the 3 blocks before", () => {
    const p = resolvePeriod("last_7_days", "2026-12-08T15:00:00.000Z", CHI);
    expect(p.current).toEqual({ start: "2026-12-01", end: "2026-12-07" });
    expect(p.prior).toEqual([
      { start: "2026-11-10", end: "2026-11-16" },
      { start: "2026-11-17", end: "2026-11-23" },
      { start: "2026-11-24", end: "2026-11-30" },
    ]);
    expect(p.limits).toEqual({ sources: 5, pages: 5 });
  });

  it("last_28_days: the 28 days ending yesterday, and the 3 blocks before", () => {
    const p = resolvePeriod("last_28_days", "2027-03-01T15:00:00.000Z", CHI);
    expect(p.current).toEqual({ start: "2027-02-01", end: "2027-02-28" });
    expect(p.prior).toEqual([
      { start: "2026-11-09", end: "2026-12-06" },
      { start: "2026-12-07", end: "2027-01-03" },
      { start: "2027-01-04", end: "2027-01-31" },
    ]);
    expect(p.limits).toEqual({ sources: 10, pages: 20 });
  });
});
