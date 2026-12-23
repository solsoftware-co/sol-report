import { getSiteWithServiceAccount, SolApiNotFoundError, type AnalyticsReport, type SolApiConfig } from "../lib/sol-api.js";
import { fetchGa4Report, type Ga4Report } from "../report/ga4.js";
import type { ResolvedPeriod } from "../report/periods.js";

export type FetchAnalyticsResult = { status: "ok"; data: Ga4Report } | { status: "skipped"; reason: string };

/**
 * The report's GA4 numbers. A site that can't have a report (gone, no GA4
 * property, no service account) is "skipped" rather than an error: nothing
 * to retry, and the old service also just logged and moved on.
 *
 * The service account's key is only ever used inside this call. Never return
 * it: a Workflow step's result is stored.
 *
 * Throws GoogleApiError for a GA4 failure; the Workflow decides whether it's
 * worth retrying (`.permanent`).
 */
export async function fetchAnalytics(
  config: SolApiConfig,
  report: Pick<AnalyticsReport, "clientId" | "siteId">,
  period: ResolvedPeriod
): Promise<FetchAnalyticsResult> {
  let site;
  try {
    site = await getSiteWithServiceAccount(config, report.clientId, report.siteId);
  } catch (err) {
    if (err instanceof SolApiNotFoundError) return { status: "skipped", reason: "site no longer exists" };
    throw err;
  }
  if (!site.ga4PropertyId) return { status: "skipped", reason: "site has no GA4 property" };
  if (!site.googleServiceAccount) return { status: "skipped", reason: "site has no Google service account for GA4" };

  return { status: "ok", data: await fetchGa4Report(site.googleServiceAccount, site.ga4PropertyId, period) };
}
