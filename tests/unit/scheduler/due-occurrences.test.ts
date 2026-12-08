import { describe, it, expect } from "vitest";
import { dueOccurrences, instanceIdFor } from "../../../src/scheduler/due-occurrences.js";
import type { AnalyticsReport } from "../../../src/lib/sol-api.js";

const ID = "7811e816-683c-4b05-a7e4-04e7cb9fcd6c";

function report(overrides: Partial<AnalyticsReport> = {}): AnalyticsReport {
  return {
    id: ID,
    clientId: "sol",
    siteId: "11111111-1111-4111-8111-111111111111",
    siteName: "Sol",
    ga4PropertyId: "123",
    clientTimezone: "America/Chicago",
    enabled: true,
    cron: "0 9 * * 2",
    lookback: "last_week",
    lastRunAt: null,
    channelIds: [],
    ...overrides,
  };
}

const at = (s: string) => new Date(s);

describe("dueOccurrences", () => {
  it("schedules a weekly report on its day, at the client's local time", () => {
    const { occurrences, invalid } = dueOccurrences([report()], at("2026-12-08T00:00:00Z")); // Tuesday
    expect(invalid).toEqual([]);
    expect(occurrences).toEqual([
      {
        analyticsReportId: ID,
        clientId: "sol",
        occurrence: "2026-12-08T15:00:00.000Z",
        sendAt: "2026-12-08T15:00:00.000Z",
        timezone: "America/Chicago",
        cron: "0 9 * * 2",
        lookback: "last_week",
        instanceId: `${ID}_202612081500`,
      },
    ]);
    expect(dueOccurrences([report()], at("2026-12-09T00:00:00Z")).occurrences).toEqual([]);
  });

  it("includes a run exactly at the window start and excludes one exactly at the end", () => {
    const utcMidnight = report({ clientTimezone: "UTC", cron: "0 0 * * *" });
    const { occurrences } = dueOccurrences([utcMidnight], at("2026-12-08T00:00:00Z"));
    expect(occurrences.map((o) => o.occurrence)).toEqual(["2026-12-08T00:00:00.000Z"]);
  });

  it("matches on the client's day, not the UTC day (Tokyo Monday 08:00 = Sunday 23:00 UTC)", () => {
    const tokyo = report({ clientTimezone: "Asia/Tokyo", cron: "0 8 * * 1" });
    expect(dueOccurrences([tokyo], at("2026-12-06T00:00:00Z")).occurrences.map((o) => o.occurrence)).toEqual([
      "2026-12-06T23:00:00.000Z",
    ]);
    expect(dueOccurrences([tokyo], at("2026-12-07T00:00:00Z")).occurrences).toEqual([]);
  });

  it("follows DST: Chicago 09:00 is 15:00 UTC in winter and 14:00 UTC in summer", () => {
    const daily = report({ cron: "0 9 * * *" });
    expect(dueOccurrences([daily], at("2027-03-12T00:00:00Z")).occurrences[0].occurrence).toBe("2027-03-12T15:00:00.000Z");
    expect(dueOccurrences([daily], at("2027-03-15T00:00:00Z")).occurrences[0].occurrence).toBe("2027-03-15T14:00:00.000Z");
  });

  it("schedules every run exactly once across consecutive ticks, through a DST change", () => {
    // 18:30 Chicago: on the spring-forward Sunday two local days' runs fall
    // in the same UTC day; the tiled windows still see each run once.
    const evening = report({ cron: "30 18 * * *" });
    const seen: string[] = [];
    for (let day = 8; day <= 21; day++) {
      const start = at(`2027-03-${String(day).padStart(2, "0")}T00:00:00Z`);
      seen.push(...dueOccurrences([evening], start).occurrences.map((o) => o.occurrence));
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain("2027-03-14T00:30:00.000Z"); // Sat 13th 18:30 CST
    expect(seen).toContain("2027-03-14T23:30:00.000Z"); // Sun 14th 18:30 CDT
    // Windows 8–21 Mar UTC cover local days 7–21 Mar: 15 runs.
    expect(seen).toHaveLength(15);
  });

  it("rolls a weekend send to Monday but keys everything on the original occurrence", () => {
    // 2 Jan 2027 is a Saturday.
    const monthly = report({ cron: "0 9 2 * *", lookback: "last_month" });
    const [o] = dueOccurrences([monthly], at("2027-01-02T00:00:00Z")).occurrences;
    expect(o.occurrence).toBe("2027-01-02T15:00:00.000Z");
    expect(o.sendAt).toBe("2027-01-04T15:00:00.000Z");
    expect(o.instanceId).toBe(`${ID}_202701021500`);
    expect(o.lookback).toBe("last_month");
    // Monday's tick doesn't schedule it again.
    expect(dueOccurrences([monthly], at("2027-01-04T00:00:00Z")).occurrences).toEqual([]);
  });

  it("skips invalid reports and still schedules the rest", () => {
    const good = report();
    const bad = [
      report({ id: "22222222-2222-4222-8222-222222222222", cron: "0 9,17 * * *" }),
      report({ id: "33333333-3333-4333-8333-333333333333", cron: "0 9 31 2 *" }),
      report({ id: "44444444-4444-4444-8444-444444444444", clientTimezone: "America/Chicgo" }),
      report({ id: "55555555-5555-4555-8555-555555555555", lookback: "last_year" }),
      report({ id: "not-a-uuid" }),
    ];
    const { occurrences, invalid } = dueOccurrences([...bad, good], at("2026-12-08T00:00:00Z"));
    expect(occurrences.map((o) => o.analyticsReportId)).toEqual([ID]);
    expect(invalid.map((i) => i.analyticsReportId)).toEqual(bad.map((b) => b.id));
    expect(invalid[0].reason).toMatch(/more than once a day/);
    expect(invalid[1].reason).toMatch(/never fires/);
    expect(invalid[2].reason).toMatch(/invalid/);
    expect(invalid[3].reason).toMatch(/lookback/);
  });
});

describe("instanceIdFor", () => {
  it("is the lowercased report id and the occurrence, using only safe characters", () => {
    const id = instanceIdFor(ID.toUpperCase(), at("2026-12-08T15:00:00Z"));
    expect(id).toBe(`${ID}_202612081500`);
    expect(id).toMatch(/^[a-z0-9_-]+$/);
    expect(id.length).toBeLessThanOrEqual(100);
  });
});
