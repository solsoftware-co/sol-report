import {
  ANALYTICS_READONLY_SCOPE,
  fetchWithTimeout,
  getAccessToken,
  GoogleApiError,
  type GoogleServiceAccount,
} from "../lib/google-auth.js";
import type { DateRange, ResolvedPeriod } from "./periods.js";

// GA4 Data API over REST. The old service's @google-analytics/data client is
// gRPC and doesn't run on Workers. The queries are the old service's
// (sol-notificaiton-service/src/lib/analytics.ts), batched: Google allows up
// to 5 reports per batchRunReports call, so a report takes 2 calls (current
// period, prior periods) instead of the old 10.

const GA4_API = "https://analyticsdata.googleapis.com/v1beta";

/** The raw numbers a report is built from. Phase 4 turns these into display-ready fields. */
export interface Ga4Report {
  period: ResolvedPeriod;
  /**
   * Current-period totals. sessions, activeUsers and newUsers are the SUM of
   * the daily rows, as the old service did (so activeUsers counts a user once
   * per day they visited, not once per period); keep it that way so reports
   * read the same after cutover.
   */
  totals: PeriodTotals;
  /** One row per day GA4 has data for (days with no data are absent), oldest first. date is YYYYMMDD. */
  daily: { date: string; sessions: number; activeUsers: number; newUsers: number }[];
  topSources: { source: string; sessions: number }[];
  topPages: { path: string; views: number }[];
  /**
   * Totals for each prior period, oldest first: GA4's own period totals
   * (activeUsers is unique per period here). Empty if they couldn't be
   * fetched; a report still goes out without its history, as before.
   */
  prior: (DateRange & PeriodTotals)[];
  /** Why `prior` is empty, if it is because of an error. */
  priorError?: string;
}

export interface PeriodTotals {
  sessions: number;
  activeUsers: number;
  newUsers: number;
  avgSessionDurationSecs: number;
}

interface RunReportRequest {
  dateRanges: DateRange[];
  dimensions?: { name: string }[];
  metrics: { name: string }[];
  orderBys?: ({ dimension: { dimensionName: string }; desc: boolean } | { metric: { metricName: string }; desc: boolean })[];
  limit?: number;
}

interface RunReportResponse {
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
}

const TOTALS_METRICS = [{ name: "sessions" }, { name: "activeUsers" }, { name: "newUsers" }, { name: "averageSessionDuration" }];

/** The current period: daily sessions/users, average duration, top sources and top pages. */
export function currentPeriodRequests(period: ResolvedPeriod): RunReportRequest[] {
  const dateRanges = [period.current];
  return [
    {
      dateRanges,
      dimensions: [{ name: "date" }],
      metrics: [{ name: "sessions" }, { name: "activeUsers" }, { name: "newUsers" }],
      orderBys: [{ dimension: { dimensionName: "date" }, desc: false }],
    },
    { dateRanges, metrics: [{ name: "averageSessionDuration" }] },
    {
      dateRanges,
      dimensions: [{ name: "sessionSource" }],
      metrics: [{ name: "sessions" }],
      orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
      limit: period.limits.sources,
    },
    {
      dateRanges,
      dimensions: [{ name: "pagePath" }],
      metrics: [{ name: "screenPageViews" }],
      orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
      limit: period.limits.pages,
    },
  ];
}

/** One totals report per prior period. */
export function priorPeriodRequests(period: ResolvedPeriod): RunReportRequest[] {
  return period.prior.map((range) => ({ dateRanges: [range], metrics: TOTALS_METRICS }));
}

function num(response: RunReportResponse, row: number, metric: number): number {
  const value = response.rows?.[row]?.metricValues?.[metric]?.value;
  return value ? Math.round(parseFloat(value)) : 0;
}

function dim(response: RunReportResponse, row: number, dimension: number): string {
  return response.rows?.[row]?.dimensionValues?.[dimension]?.value ?? "";
}

/**
 * Fetches everything a report needs from GA4 for one property. Throws
 * GoogleApiError (check `.permanent`) for the current period; the prior
 * periods only ever degrade to an empty `prior`.
 */
export async function fetchGa4Report(
  account: GoogleServiceAccount,
  propertyId: string,
  period: ResolvedPeriod
): Promise<Ga4Report> {
  const token = await getAccessToken(account, ANALYTICS_READONLY_SCOPE);
  const context = { propertyId, serviceAccountEmail: account.email };

  const [daily, duration, sources, pages] = await batchRunReports(token, currentPeriodRequests(period), context);

  const dailyRows = (daily.rows ?? []).map((_, i) => ({
    date: dim(daily, i, 0),
    sessions: num(daily, i, 0),
    activeUsers: num(daily, i, 1),
    newUsers: num(daily, i, 2),
  }));
  const sum = (key: "sessions" | "activeUsers" | "newUsers") => dailyRows.reduce((total, row) => total + row[key], 0);

  let prior: Ga4Report["prior"] = [];
  let priorError: string | undefined;
  try {
    const responses = await batchRunReports(token, priorPeriodRequests(period), context);
    prior = period.prior.map((range, i) => ({
      ...range,
      sessions: num(responses[i], 0, 0),
      activeUsers: num(responses[i], 0, 1),
      newUsers: num(responses[i], 0, 2),
      avgSessionDurationSecs: num(responses[i], 0, 3),
    }));
  } catch (err) {
    priorError = err instanceof GoogleApiError ? err.readableReason : (err as Error).message;
  }

  return {
    period,
    totals: {
      sessions: sum("sessions"),
      activeUsers: sum("activeUsers"),
      newUsers: sum("newUsers"),
      avgSessionDurationSecs: num(duration, 0, 0),
    },
    daily: dailyRows,
    topSources: (sources.rows ?? []).map((_, i) => ({ source: dim(sources, i, 0), sessions: num(sources, i, 0) })),
    topPages: (pages.rows ?? []).map((_, i) => ({ path: dim(pages, i, 0), views: num(pages, i, 0) })),
    prior,
    ...(priorError ? { priorError } : {}),
  };
}

async function batchRunReports(
  token: string,
  requests: RunReportRequest[],
  context: { propertyId: string; serviceAccountEmail: string }
): Promise<RunReportResponse[]> {
  const response = await fetchWithTimeout(
    `${GA4_API}/properties/${encodeURIComponent(context.propertyId)}:batchRunReports`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requests }),
    },
    20_000
  );

  const body = (await response.json().catch(() => null)) as
    | { reports?: RunReportResponse[]; error?: { code?: number; message?: string; status?: string } }
    | null;
  if (!response.ok || !body?.reports) {
    const message = body?.error?.message ?? `HTTP ${response.status}`;
    throw new GoogleApiError(
      response.status,
      readableGa4Reason(response.status, message, context),
      `GA4 batchRunReports ${response.status}: ${message}`
    );
  }
  if (body.reports.length !== requests.length) {
    throw new GoogleApiError(502, "GA4 returned an unexpected response", `GA4 returned ${body.reports.length} reports for ${requests.length} requests`);
  }
  return body.reports;
}

/**
 * GA4 errors are { error: { code, message, status } }. These cover the
 * misconfigurations we expect; anything else passes Google's message through.
 */
export function readableGa4Reason(
  status: number,
  message: string,
  context: { propertyId: string; serviceAccountEmail: string }
): string {
  if (status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(message)) {
    return `The Google Analytics Data API isn't enabled in the Google Cloud project of ${context.serviceAccountEmail}`;
  }
  if (status === 403) {
    return `GA4 property ${context.propertyId} isn't shared with ${context.serviceAccountEmail}: add it as a Viewer in GA4 (Admin > Property access management)`;
  }
  if (status === 404 || (status === 400 && /property/i.test(message))) {
    return `GA4 property ${context.propertyId} doesn't exist: check the site's GA4 property ID`;
  }
  if (status === 429) return "GA4's quota for this property is used up for now";
  if (status >= 500) return "GA4 didn't respond properly";
  return `GA4 rejected the request: ${message}`;
}
