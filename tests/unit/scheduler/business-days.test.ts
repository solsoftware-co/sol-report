import { describe, it, expect } from "vitest";
import { getUSFederalHolidays, isNonHolidayWeekday, localDate, rollToBusinessDay } from "../../../src/scheduler/business-days.js";

const CHI = "America/Chicago";
const iso = (d: Date) => d.toISOString();

describe("getUSFederalHolidays (ported as is from the old service)", () => {
  it("has the observed dates, including New Year's Eve, Christmas Eve and Dec 26", () => {
    const h = getUSFederalHolidays(2026);
    for (const day of [
      "2026-01-01", "2026-01-19", "2026-02-16", "2026-05-25", "2026-06-19",
      "2026-07-03", // Jul 4 is a Saturday -> observed Friday
      "2026-09-07", "2026-10-12", "2026-11-11", "2026-11-26",
      "2026-12-24", "2026-12-25", "2026-12-31",
    ]) {
      expect(h.has(day), day).toBe(true);
    }
    // Dec 26 2026 is a Saturday, observed Friday the 25th (already a holiday).
    expect(h.has("2026-12-26")).toBe(false);
    // The Friday after Thanksgiving isn't in the list.
    expect(h.has("2026-11-27")).toBe(false);
  });

  it("treats weekends and holidays as non-business days", () => {
    expect(isNonHolidayWeekday(new Date("2026-12-08T00:00:00Z"))).toBe(true); // Tuesday
    expect(isNonHolidayWeekday(new Date("2026-12-05T00:00:00Z"))).toBe(false); // Saturday
    expect(isNonHolidayWeekday(new Date("2026-12-24T00:00:00Z"))).toBe(false); // Christmas Eve
  });
});

describe("localDate", () => {
  it("is the client's calendar date, not the UTC one", () => {
    // Tokyo Monday 08:00 is Sunday 23:00 UTC.
    expect(iso(localDate(new Date("2026-12-06T23:00:00Z"), "Asia/Tokyo"))).toBe("2026-12-07T00:00:00.000Z");
    // Chicago Friday 20:00 is Saturday 02:00 UTC.
    expect(iso(localDate(new Date("2026-12-05T02:00:00Z"), CHI))).toBe("2026-12-04T00:00:00.000Z");
  });
});

describe("rollToBusinessDay", () => {
  it("leaves a business-day send alone", () => {
    const tue = new Date("2026-12-08T15:00:00Z"); // Tue 09:00 CST
    expect(rollToBusinessDay(tue, CHI)).toEqual(tue);
  });

  it("moves Saturday 09:00 to Monday 09:00 local", () => {
    expect(iso(rollToBusinessDay(new Date("2026-12-05T15:00:00Z"), CHI))).toBe("2026-12-07T15:00:00.000Z");
  });

  it("skips an observed holiday next to a weekend (Independence Day 2026)", () => {
    // Fri 3 Jul 09:00 CDT (observed Jul 4) -> Mon 6 Jul 09:00 CDT.
    expect(iso(rollToBusinessDay(new Date("2026-07-03T14:00:00Z"), CHI))).toBe("2026-07-06T14:00:00.000Z");
  });

  it("moves Thanksgiving to the Friday after", () => {
    expect(iso(rollToBusinessDay(new Date("2026-11-26T15:00:00Z"), CHI))).toBe("2026-11-27T15:00:00.000Z");
  });

  it("moves Christmas Eve 2026 to Monday Dec 28", () => {
    expect(iso(rollToBusinessDay(new Date("2026-12-24T15:00:00Z"), CHI))).toBe("2026-12-28T15:00:00.000Z");
  });

  it("keeps the same local time across a DST change", () => {
    // Sat 13 Mar 2027 09:00 CST -> Mon 15 Mar 09:00 CDT (one hour earlier in UTC).
    expect(iso(rollToBusinessDay(new Date("2027-03-13T15:00:00Z"), CHI))).toBe("2027-03-15T14:00:00.000Z");
  });

  it("uses the local date: a Tokyo Monday that's Sunday in UTC is a business day", () => {
    const tokyoMonday = new Date("2026-12-06T23:00:00Z");
    expect(rollToBusinessDay(tokyoMonday, "Asia/Tokyo")).toEqual(tokyoMonday);
  });

  it("uses the local date: a Chicago Friday evening that's Saturday in UTC stays", () => {
    const fridayEvening = new Date("2026-12-05T02:00:00Z");
    expect(rollToBusinessDay(fridayEvening, CHI)).toEqual(fridayEvening);
  });
});
