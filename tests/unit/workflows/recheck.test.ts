import { describe, it, expect } from "vitest";
import { recheckReport } from "../../../src/workflows/recheck.js";
import type { ReportParams } from "../../../src/workflows/report.js";

const ID = "7811e816-683c-4b05-a7e4-04e7cb9fcd6c";

const params: ReportParams = {
  analyticsReportId: ID,
  clientId: "sol",
  occurrence: "2026-12-08T15:00:00.000Z",
  sendAt: "2026-12-08T15:00:00.000Z",
  timezone: "America/Chicago",
  cron: "0 9 * * 2",
  lookback: "last_week",
  traceId: "00000000-0000-4000-8000-000000000000",
};

const report = {
  id: ID,
  clientId: "sol",
  clientTimezone: "America/Chicago",
  enabled: true,
  cron: "0 9 * * 2",
  lookback: "last_week",
  lastRunAt: null as string | null,
};

const ok = (data: unknown) => Response.json({ success: true, data });
const notFound = () => Response.json({ success: false, error: { code: "NOT_FOUND", message: "not found" } }, { status: 404 });

/** Routes the report and client lookups; `paths` records what was called. */
function config(opts: { report?: Response; client?: Response } = {}, paths: string[] = []) {
  return {
    SOL_API_KEY: "test-sol-api-key",
    SOL_API: {
      fetch: async (input: RequestInfo) => {
        const path = new URL(String(input)).pathname;
        paths.push(path);
        if (path === `/v1/clients/sol/analytics-reports/${ID}`) return opts.report ?? ok(report);
        if (path === "/v1/clients/sol") return opts.client ?? ok({ id: "sol", active: true });
        throw new Error(`unexpected ${path}`);
      },
    } as unknown as Fetcher,
  };
}

describe("recheckReport", () => {
  it("sends when the report is enabled, unchanged and unsent, and the client is active", async () => {
    const paths: string[] = [];
    expect(await recheckReport(config({}, paths), params)).toEqual({ send: true, report });
    expect(paths).toEqual([`/v1/clients/sol/analytics-reports/${ID}`, "/v1/clients/sol"]);
  });

  it("stops when the report was deleted or disabled", async () => {
    expect(await recheckReport(config({ report: notFound() }), params)).toEqual({ send: false, reason: "report no longer exists" });
    expect(await recheckReport(config({ report: ok({ ...report, enabled: false }) }), params)).toEqual({
      send: false,
      reason: "report is disabled",
    });
  });

  it("stops when the schedule changed since the tick", async () => {
    for (const changed of [{ cron: "0 10 * * 2" }, { clientTimezone: "America/New_York" }]) {
      expect(await recheckReport(config({ report: ok({ ...report, ...changed }) }), params)).toEqual({
        send: false,
        reason: "report's schedule changed since it was scheduled",
      });
    }
  });

  it("stops when this occurrence (or a later one) is already recorded as sent", async () => {
    for (const lastRunAt of ["2026-12-08T15:00:00Z", "2026-12-15T15:00:00Z"]) {
      expect(await recheckReport(config({ report: ok({ ...report, lastRunAt }) }), params)).toEqual({
        send: false,
        reason: "occurrence already sent",
      });
    }
    // An earlier run doesn't stop it.
    expect(
      (await recheckReport(config({ report: ok({ ...report, lastRunAt: "2026-12-01T15:00:00Z" }) }), params)).send
    ).toBe(true);
  });

  it("stops when the client is inactive or gone (sol-api answers 404 for both)", async () => {
    expect(await recheckReport(config({ client: notFound() }), params)).toEqual({ send: false, reason: "client is inactive or gone" });
  });

  it("throws on any other sol-api failure, so the step retries", async () => {
    const down = Response.json({ success: false, error: { code: "INTERNAL_ERROR", message: "boom" } }, { status: 500 });
    await expect(recheckReport(config({ report: down }), params)).rejects.toThrow(/HTTP 500/);
  });
});
