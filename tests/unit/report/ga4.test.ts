import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { fetchGa4Report, readableGa4Reason } from "../../../src/report/ga4.js";
import { resolvePeriod } from "../../../src/report/periods.js";
import { GoogleApiError, type GoogleServiceAccount } from "../../../src/lib/google-auth.js";
import { testServiceAccount } from "../helpers-google.js";

let account: GoogleServiceAccount;
beforeAll(async () => {
  ({ account } = await testServiceAccount());
});
afterEach(() => vi.restoreAllMocks());

const period = resolvePeriod("last_week", "2026-12-08T15:00:00.000Z", "America/Chicago");
const PROPERTY = "123456789";

const row = (dims: string[], metrics: (number | string)[]) => ({
  dimensionValues: dims.map((value) => ({ value })),
  metricValues: metrics.map((m) => ({ value: String(m) })),
});

const CURRENT = {
  reports: [
    { rows: [row(["20261130"], [10, 8, 3]), row(["20261201"], [20, 15, 5])] },
    { rows: [row([], ["95.6"])] },
    { rows: [row(["google"], [18]), row(["(direct)"], [12])] },
    { rows: [row(["/"], [40]), row(["/contact"], [7])] },
  ],
};
const PRIOR = {
  reports: [
    { rows: [row([], [11, 9, 4, "80.2"])] },
    { rows: [row([], [12, 10, 4, 81])] },
    { rows: [row([], [13, 11, 5, 82])] },
  ],
};

/** Fakes Google: the token endpoint, then each batchRunReports call in turn. */
function fakeGoogle(...batches: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "ya29.token" });
    const next = batches.shift();
    if (!next) throw new Error(`unexpected call ${url}`);
    return next;
  });
  return calls;
}

describe("fetchGa4Report", () => {
  it("asks GA4 for the current period and the 3 prior periods in two batches", async () => {
    const calls = fakeGoogle(Response.json(CURRENT), Response.json(PRIOR));
    await fetchGa4Report(account, PROPERTY, period);

    const batches = calls.filter((c) => c.url.includes(":batchRunReports"));
    expect(batches).toHaveLength(2);
    expect(batches[0].url).toBe(`https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY}:batchRunReports`);
    expect((batches[0].init.headers as Record<string, string>).Authorization).toBe("Bearer ya29.token");

    const current = JSON.parse(String(batches[0].init.body)).requests;
    expect(current).toHaveLength(4);
    for (const r of current) expect(r.dateRanges).toEqual([{ start: "2026-11-30", end: "2026-12-06" }]);
    expect(current[2]).toMatchObject({ dimensions: [{ name: "sessionSource" }], limit: 5 });
    expect(current[3]).toMatchObject({ dimensions: [{ name: "pagePath" }], limit: 5 });

    const prior = JSON.parse(String(batches[1].init.body)).requests;
    expect(prior.map((r: { dateRanges: unknown[] }) => r.dateRanges[0])).toEqual(period.prior);
  });

  it("returns the numbers, with current totals summed from the daily rows (as the old service did)", async () => {
    fakeGoogle(Response.json(CURRENT), Response.json(PRIOR));
    const report = await fetchGa4Report(account, PROPERTY, period);
    expect(report.totals).toEqual({ sessions: 30, activeUsers: 23, newUsers: 8, avgSessionDurationSecs: 96 });
    expect(report.daily).toEqual([
      { date: "20261130", sessions: 10, activeUsers: 8, newUsers: 3 },
      { date: "20261201", sessions: 20, activeUsers: 15, newUsers: 5 },
    ]);
    expect(report.topSources).toEqual([{ source: "google", sessions: 18 }, { source: "(direct)", sessions: 12 }]);
    expect(report.topPages).toEqual([{ path: "/", views: 40 }, { path: "/contact", views: 7 }]);
    expect(report.prior).toEqual([
      { ...period.prior[0], sessions: 11, activeUsers: 9, newUsers: 4, avgSessionDurationSecs: 80 },
      { ...period.prior[1], sessions: 12, activeUsers: 10, newUsers: 4, avgSessionDurationSecs: 81 },
      { ...period.prior[2], sessions: 13, activeUsers: 11, newUsers: 5, avgSessionDurationSecs: 82 },
    ]);
    expect(report.priorError).toBeUndefined();
  });

  it("handles a property with no data at all", async () => {
    fakeGoogle(Response.json({ reports: [{}, {}, {}, {}] }), Response.json({ reports: [{}, {}, {}] }));
    const report = await fetchGa4Report(account, PROPERTY, period);
    expect(report.totals).toEqual({ sessions: 0, activeUsers: 0, newUsers: 0, avgSessionDurationSecs: 0 });
    expect(report.daily).toEqual([]);
    expect(report.topSources).toEqual([]);
  });

  it("still returns the current period when the prior periods fail", async () => {
    fakeGoogle(Response.json(CURRENT), Response.json({ error: { code: 503, message: "backend error" } }, { status: 503 }));
    const report = await fetchGa4Report(account, PROPERTY, period);
    expect(report.totals.sessions).toBe(30);
    expect(report.prior).toEqual([]);
    expect(report.priorError).toBe("GA4 didn't respond properly");
  });

  it("throws a readable, permanent error when the property isn't shared with the service account", async () => {
    fakeGoogle(
      Response.json(
        { error: { code: 403, message: "User does not have sufficient permissions for this property.", status: "PERMISSION_DENIED" } },
        { status: 403 }
      )
    );
    const err = await fetchGa4Report(account, PROPERTY, period).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleApiError);
    expect(err.permanent).toBe(true);
    expect(err.readableReason).toBe(
      `GA4 property ${PROPERTY} isn't shared with ${account.email}: add it as a Viewer in GA4 (Admin > Property access management)`
    );
  });

  it("throws a retryable error for quota and server errors", async () => {
    fakeGoogle(Response.json({ error: { code: 429, message: "Exhausted property tokens", status: "RESOURCE_EXHAUSTED" } }, { status: 429 }));
    const err = await fetchGa4Report(account, PROPERTY, period).catch((e) => e);
    expect(err.permanent).toBe(false);
  });
});

describe("readableGa4Reason", () => {
  const ctx = { propertyId: PROPERTY, serviceAccountEmail: "sa@x.iam.gserviceaccount.com" };
  it("names the common misconfigurations", () => {
    expect(readableGa4Reason(403, "Google Analytics Data API has not been used in project 123 before or it is disabled", ctx)).toMatch(
      /isn't enabled/
    );
    expect(readableGa4Reason(404, "Requested entity was not found.", ctx)).toMatch(/doesn't exist/);
    expect(readableGa4Reason(400, "Property 'x' is not a valid property", ctx)).toMatch(/doesn't exist/);
    expect(readableGa4Reason(400, "Field foo is invalid", ctx)).toBe("GA4 rejected the request: Field foo is invalid");
  });
});
