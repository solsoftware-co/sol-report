import type { ReportParams } from "../workflows/report.js";

export interface Env {
  ENVIRONMENT: string;
  SOL_API: Fetcher;
  /** sol-api's X-API-Key for this environment (Worker secret). */
  SOL_API_KEY: string;
  REPORT_WORKFLOW: Workflow<ReportParams>;
  /** Released package.json version, injected at deploy time by CI (release.yml). Unset locally. */
  APP_VERSION?: string;
}

export type AppEnv = {
  Bindings: Env;
};
