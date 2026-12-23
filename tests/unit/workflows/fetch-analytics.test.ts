import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { fetchAnalytics } from "../../../src/workflows/fetch-analytics.js";
import { resolvePeriod } from "../../../src/report/periods.js";
import type { GoogleServiceAccount } from "../../../src/lib/google-auth.js";
import { testServiceAccount } from "../helpers-google.js";

let account: GoogleServiceAccount;
beforeAll(async () => {
  ({ account } = await testServiceAccount());
});
afterEach(() => vi.restoreAllMocks());

const SITE_ID = "11111111-1111-4111-8111-111111111111";
const period = resolvePeriod("last_week", "2026-12-08T15:00:00.000Z", "America/Chicago");
const report = { clientId: "sol", siteId: SITE_ID };

function solApi(site: Response, seen: string[] = []) {
  return {
    SOL_API_KEY: "test-sol-api-key",
    SOL_API: {
      fetch: async (input: RequestInfo) => {
        const url = new URL(String(input));
        seen.push(url.pathname + url.search);
        return site;
      },
    } as unknown as Fetcher,
  };
}

const site = (overrides: Record<string, unknown>) =>
  Response.json({
    success: true,
    data: { id: SITE_ID, clientId: "sol", name: "Sol", domain: null, ga4PropertyId: "123", ga4ServiceAccountId: "x", ...overrides },
  });

describe("fetchAnalytics", () => {
  it("asks sol-api for the site with its service account", async () => {
    const seen: string[] = [];
    await fetchAnalytics(solApi(site({ ga4PropertyId: null }), seen), report, period);
    expect(seen).toEqual([`/v1/clients/sol/sites/${SITE_ID}?include=googleServiceAccount`]);
  });

  it("skips a site that's gone, has no GA4 property, or has no service account", async () => {
    const gone = Response.json({ success: false, error: { code: "NOT_FOUND", message: "nope" } }, { status: 404 });
    expect(await fetchAnalytics(solApi(gone), report, period)).toEqual({ status: "skipped", reason: "site no longer exists" });
    expect(await fetchAnalytics(solApi(site({ ga4PropertyId: null, googleServiceAccount: account })), report, period)).toEqual({
      status: "skipped",
      reason: "site has no GA4 property",
    });
    expect(await fetchAnalytics(solApi(site({})), report, period)).toEqual({
      status: "skipped",
      reason: "site has no Google service account for GA4",
    });
  });

  it("fetches GA4 and never puts the service account's key in its result", async () => {
    // Google: the token endpoint, then the current-period batch (4 reports) and the prior batch (3).
    let batch = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("oauth2")) return Response.json({ access_token: "ya29.token" });
      batch++;
      return Response.json({ reports: batch === 1 ? [{}, {}, {}, {}] : [{}, {}, {}] });
    });

    const result = await fetchAnalytics(solApi(site({ googleServiceAccount: account })), report, period);
    expect(result.status).toBe("ok");
    const serialised = JSON.stringify(result);
    expect(serialised).not.toContain("PRIVATE KEY");
    expect(serialised).not.toContain(account.email);
    expect(serialised).not.toContain("ya29");
  });
});
