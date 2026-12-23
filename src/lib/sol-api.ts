// Typed client for sol-api, reached through the SOL_API service binding with
// X-API-Key auth (same pattern as sol-integrate's lib/sol-api.ts). sol-report
// has no database: report config, clients and (later) GA4 credentials and
// channels all live behind sol-api.

import type { GoogleServiceAccount } from "./google-auth.js";
import { traceHeaders } from "./log-context.js";

const FETCH_TIMEOUT_MS = 10_000;

// The host is ignored by a service binding; only the path matters.
const BINDING_BASE_URL = "https://sol-api";

type ApiEnvelope<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; message: string; details?: unknown } };

export class SolApiNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SolApiNotFoundError";
  }
}

export interface SolApiConfig {
  SOL_API: Fetcher;
  SOL_API_KEY: string;
}

async function solApiFetch<T>(config: SolApiConfig, path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let response: Response;
  try {
    response = await config.SOL_API.fetch(`${BINDING_BASE_URL}${path}`, {
      ...init,
      headers: {
        "X-API-Key": config.SOL_API_KEY,
        "Content-Type": "application/json",
        // So sol-api logs under the same trace (SOL-46).
        ...traceHeaders(),
        ...init?.headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  // Read as text first so a non-JSON response (e.g. a Cloudflare error page
  // like "error code: 1042") surfaces with its status and body, rather than
  // as an opaque JSON SyntaxError.
  const text = await response.text();
  let body: ApiEnvelope<T>;
  try {
    body = JSON.parse(text) as ApiEnvelope<T>;
  } catch {
    throw new Error(`sol-api returned non-JSON (HTTP ${response.status}) for ${path}: ${text.slice(0, 200).trim()}`);
  }

  if (!body.success) {
    if (response.status === 404) throw new SolApiNotFoundError(body.error.message);
    throw new Error(`sol-api ${path} failed (HTTP ${response.status}): ${body.error.message}`);
  }
  return body.data;
}

/**
 * An analytics report as sol-api returns it (sol-api
 * services/analytics-reports.ts AnalyticsReportResponse). Unvalidated: the
 * scheduler re-checks every field it relies on (scheduler/due-occurrences.ts).
 */
export interface AnalyticsReport {
  id: string;
  clientId: string;
  siteId: string;
  siteName: string;
  ga4PropertyId: string | null;
  clientTimezone: string;
  enabled: boolean;
  cron: string;
  lookback: string;
  lastRunAt: string | null;
  channelIds: string[];
}

/** Every enabled report of an active client: what the daily tick schedules from. */
export function listDueCandidateReports(config: SolApiConfig): Promise<AnalyticsReport[]> {
  return solApiFetch(config, "/v1/analytics-reports?enabled=true&active=true");
}

/** One of a client's reports. Throws SolApiNotFoundError if it's gone. */
export function getAnalyticsReport(config: SolApiConfig, clientId: string, reportId: string): Promise<AnalyticsReport> {
  return solApiFetch(
    config,
    `/v1/clients/${encodeURIComponent(clientId)}/analytics-reports/${encodeURIComponent(reportId)}`
  );
}

/**
 * An active client. sol-api answers 404 for an inactive client as well as a
 * missing one, so SolApiNotFoundError means "don't send".
 */
export function getActiveClient(config: SolApiConfig, clientId: string): Promise<{ id: string; active: boolean }> {
  return solApiFetch(config, `/v1/clients/${encodeURIComponent(clientId)}`);
}

/** A client's site, with the Google service account that reads its GA4 when it has one. */
export interface SiteWithServiceAccount {
  id: string;
  clientId: string;
  name: string;
  domain: string | null;
  ga4PropertyId: string | null;
  ga4ServiceAccountId: string | null;
  /** Present only when the site has a service account. Never log it or return it from a Workflow step. */
  googleServiceAccount?: GoogleServiceAccount;
}

export function getSiteWithServiceAccount(config: SolApiConfig, clientId: string, siteId: string): Promise<SiteWithServiceAccount> {
  return solApiFetch(
    config,
    `/v1/clients/${encodeURIComponent(clientId)}/sites/${encodeURIComponent(siteId)}?include=googleServiceAccount`
  );
}
