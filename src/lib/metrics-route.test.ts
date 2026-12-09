import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/db";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(),
  isAdmin: vi.fn(),
  getDb: vi.fn(),
  getDbPoolStats: vi.fn(),
  countDraftsByStatus: vi.fn(),
  getContentCacheStats: vi.fn(),
  getActiveStudentCacheStats: vi.fn(),
  getAssetCacheStats: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection }));
vi.mock("@/auth/admin", () => ({ isAdmin: mocks.isAdmin }));
vi.mock("@/db", () => ({ getDb: mocks.getDb, getDbPoolStats: mocks.getDbPoolStats }));
vi.mock("@/ai-marking/queue", () => ({ countDraftsByStatus: mocks.countDraftsByStatus }));
vi.mock("@/content/cache", () => ({ getContentCacheStats: mocks.getContentCacheStats }));
vi.mock("@/attempts/students", () => ({ getActiveStudentCacheStats: mocks.getActiveStudentCacheStats }));
vi.mock("@/storage/assets", () => ({ getAssetCacheStats: mocks.getAssetCacheStats }));

import { GET } from "@/app/api/metrics/route";
import { onRequestError } from "@/instrumentation";

describe("GET /api/metrics", () => {
  const prevToken = process.env.METRICS_TOKEN;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.METRICS_TOKEN;
    mocks.connection.mockResolvedValue(undefined);
    mocks.isAdmin.mockResolvedValue(false);
    mocks.getDb.mockResolvedValue({} as Db);
    mocks.getDbPoolStats.mockReturnValue({ total: 4, idle: 3, waiting: 0 });
    mocks.countDraftsByStatus.mockResolvedValue({ pending: 2, running: 1, done: 5, failed: 0 });
    mocks.getContentCacheStats.mockReturnValue({
      papers: { entries: 3, hits: 20, misses: 3, evictions: 0 },
      publishedPapers: { entries: 1, hits: 10, misses: 1, evictions: 0 },
      publishedSlugs: { entries: 1, hits: 15, misses: 1, evictions: 0 },
    });
    mocks.getActiveStudentCacheStats.mockReturnValue({ entries: 4, hits: 30, misses: 4, evictions: 0 });
    mocks.getAssetCacheStats.mockReturnValue({ entries: 8, bytes: 1024, maxBytes: 4096, hits: 50, misses: 8, evictions: 1 });
  });

  afterEach(() => {
    if (prevToken === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = prevToken;
    vi.restoreAllMocks();
  });

  it("rejects unauthenticated requests with 401", async () => {
    process.env.METRICS_TOKEN = "valid-metrics-secret-token";
    const res = await GET(new Request("http://localhost/api/metrics"));
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("serves Prometheus text metrics when Bearer METRICS_TOKEN matches", async () => {
    process.env.METRICS_TOKEN = "valid-metrics-secret-token";
    const res = await GET(new Request("http://localhost/api/metrics", { headers: { authorization: "Bearer valid-metrics-secret-token" } }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; version=0.0.4; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.isAdmin).not.toHaveBeenCalled();

    const body = await res.text();
    expect(body).toContain("process_resident_memory_bytes");
    expect(body).toContain('exam_db_pool_connections{state="idle"} 3');
    expect(body).toContain('exam_ai_draft_queue_size{status="pending"} 2');
    expect(body).toContain('exam_cache_hits_total{cache="assets"} 50');
    expect(body).toContain('exam_cache_hits_total{cache="papers"} 20');
    expect(body).toContain("exam_asset_cache_bytes 1024");
  });

  it("allows an authenticated admin session even when METRICS_TOKEN is unset", async () => {
    mocks.isAdmin.mockResolvedValue(true);
    const res = await GET(new Request("http://localhost/api/metrics"));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("process_uptime_seconds");
  });

  it("still returns process and asset metrics when the database is unavailable", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.isAdmin.mockResolvedValue(true);
    mocks.getDb.mockRejectedValue(new Error("connection refused"));

    const res = await GET(new Request("http://localhost/api/metrics"));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("process_resident_memory_bytes");
    expect(body).toContain("exam_asset_cache_bytes 1024");
    expect(body).not.toContain("exam_ai_draft_queue_size");
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(errSpy.mock.calls[0][0] as string)).toMatchObject({ event: "metrics_db_scrape_failed" });
  });
});

describe("onRequestError", () => {
  it("logs sanitized structured JSON without query string and increments error metric", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const err = Object.assign(new Error("boom"), { digest: "DIGEST_1" });
    await onRequestError(
      err,
      { path: "/attempts/9?secret=123", method: "POST", headers: { "x-request-id": "req-abc-123" } },
      { routerKind: "App Router", routePath: "/attempts/[attemptId]", routeType: "render", renderSource: "react-server-components", revalidateReason: undefined },
    );
    expect(errSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(errSpy.mock.calls[0][0] as string);
    expect(entry).toMatchObject({
      level: "error",
      event: "next_request_error",
      requestId: "req-abc-123",
      method: "POST",
      path: "/attempts/9",
      routePath: "/attempts/[attemptId]",
      routeType: "render",
      digest: "DIGEST_1",
    });
    expect(JSON.stringify(entry)).not.toContain("secret=123");
    errSpy.mockRestore();
  });
});
