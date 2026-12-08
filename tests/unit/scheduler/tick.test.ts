import { describe, it, expect, vi, afterEach } from "vitest";
import { runTick } from "../../../src/scheduler/tick.js";
import { InvalidEnvironmentError } from "../../../src/lib/environment.js";
import type { Env } from "../../../src/types/index.js";
import { testEnv } from "../helpers.js";

// Tuesday 8 Dec 2026, 00:00 UTC.
const controller = { cron: "0 0 * * *", scheduledTime: Date.UTC(2026, 11, 8, 0, 0, 0) };
const ID_A = "7811e816-683c-4b05-a7e4-04e7cb9fcd6c";
const ID_B = "22222222-2222-4222-8222-222222222222";

function apiReport(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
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

function solApi(reports: unknown[], seen: Request[] = []): Fetcher {
  return {
    fetch: async (input: RequestInfo, init?: RequestInit) => {
      seen.push(new Request(input, init));
      return Response.json({ success: true, data: reports });
    },
  } as unknown as Fetcher;
}

/** A fake Workflow binding: `existing` IDs already exist; `broken` IDs fail to create. */
function workflow(opts: { existing?: string[]; broken?: string[] } = {}) {
  const created: { id: string; params: unknown }[] = [];
  const existing = new Set(opts.existing ?? []);
  const broken = new Set(opts.broken ?? []);
  const binding = {
    create: async ({ id, params }: { id: string; params: unknown }) => {
      if (existing.has(id)) throw new Error("instance.already_exists");
      if (broken.has(id)) throw new Error("internal error");
      created.push({ id, params });
      existing.add(id);
      return { id };
    },
    get: async (id: string) => {
      if (!existing.has(id)) throw new Error("instance.not_found");
      return { id };
    },
  } as unknown as Env["REPORT_WORKFLOW"];
  return { binding, created };
}

function logLines(spy: ReturnType<typeof vi.spyOn>) {
  return spy.mock.calls.map((args: unknown[]) => JSON.parse(String(args[0])));
}

describe("runTick", () => {
  afterEach(() => vi.restoreAllMocks());

  it("starts one Workflow per due occurrence, with the params the Workflow needs", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const seen: Request[] = [];
    const wf = workflow();
    const result = await runTick(
      controller,
      testEnv({ SOL_API: solApi([apiReport(ID_A), apiReport(ID_B, { cron: "0 9 * * 3" })], seen), REPORT_WORKFLOW: wf.binding })
    );

    expect(result).toEqual({ reports: 2, invalid: 0, created: 1, alreadyScheduled: 0, failed: 0 });
    expect(wf.created).toHaveLength(1);
    expect(wf.created[0].id).toBe(`${ID_A}_202612081500`);
    expect(wf.created[0].params).toMatchObject({
      analyticsReportId: ID_A,
      clientId: "sol",
      occurrence: "2026-12-08T15:00:00.000Z",
      sendAt: "2026-12-08T15:00:00.000Z",
      timezone: "America/Chicago",
      cron: "0 9 * * 2",
      lookback: "last_week",
    });
    expect((wf.created[0].params as { traceId: string }).traceId).toMatch(/^[0-9a-f-]{36}$/);

    // Lists enabled reports of active clients, with the API key and the tick's trace.
    expect(new URL(seen[0].url).pathname + new URL(seen[0].url).search).toBe("/v1/analytics-reports?enabled=true&active=true");
    expect(seen[0].headers.get("X-API-Key")).toBe("test-sol-api-key");
    expect(seen[0].headers.get("X-Trace-Id")).toBe((wf.created[0].params as { traceId: string }).traceId);
  });

  it("treats an instance that already exists as scheduled, so a retried tick doesn't fail or double-start", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const wf = workflow({ existing: [`${ID_A}_202612081500`] });
    const result = await runTick(controller, testEnv({ SOL_API: solApi([apiReport(ID_A)]), REPORT_WORKFLOW: wf.binding }));
    expect(result).toMatchObject({ created: 0, alreadyScheduled: 1, failed: 0 });
    expect(wf.created).toEqual([]);
  });

  it("starts the others, then throws, when a Workflow can't be created", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const wf = workflow({ broken: [`${ID_A}_202612081500`] });
    await expect(
      runTick(controller, testEnv({ SOL_API: solApi([apiReport(ID_A), apiReport(ID_B)]), REPORT_WORKFLOW: wf.binding }))
    ).rejects.toThrow("1 of 2 report workflows couldn't be started");
    expect(wf.created.map((c) => c.id)).toEqual([`${ID_B}_202612081500`]);
    expect(logLines(err)[0]).toMatchObject({ message: "failed to schedule report", analyticsReportId: ID_A });
  });

  it("logs and skips an invalid report without failing the tick", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    // The logger writes warnings to console.error.
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    const wf = workflow();
    const result = await runTick(
      controller,
      testEnv({ SOL_API: solApi([apiReport(ID_B, { cron: "* * * * *" }), apiReport(ID_A)]), REPORT_WORKFLOW: wf.binding })
    );
    expect(result).toMatchObject({ reports: 2, invalid: 1, created: 1 });
    expect(logLines(warn)[0]).toMatchObject({ message: "skipped invalid report", analyticsReportId: ID_B });
  });

  it("throws when sol-api can't be read, so the cron run shows as failed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(runTick(controller, testEnv())).rejects.toThrow(/sol-api/);
  });

  it("logs the window start from the tick's scheduled time, with a new trace per tick", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const env = testEnv({ ENVIRONMENT: "staging", SOL_API: solApi([]), REPORT_WORKFLOW: workflow().binding });
    await runTick(controller, env);
    await runTick(controller, env);

    const ticks = logLines(log).filter((l) => l.message === "scheduler tick");
    expect(ticks[0]).toMatchObject({ environment: "staging", cron: "0 0 * * *", windowStart: "2026-12-08T00:00:00.000Z" });
    expect(ticks[0].traceId).not.toBe(ticks[1].traceId);
  });

  it("throws on a misconfigured ENVIRONMENT", async () => {
    await expect(runTick(controller, testEnv({ ENVIRONMENT: "prod" }))).rejects.toThrow(InvalidEnvironmentError);
  });
});
