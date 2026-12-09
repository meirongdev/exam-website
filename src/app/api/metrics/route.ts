import { connection } from "next/server";
import { countDraftsByStatus } from "@/ai-marking/queue";
import { getActiveStudentCacheStats } from "@/attempts/students";
import { isAdmin } from "@/auth/admin";
import { getContentCacheStats } from "@/content/cache";
import { getDb, getDbPoolStats } from "@/db";
import { logger, serializeError } from "@/lib/logger";
import { metricsTokenMatches, renderAllMetrics, type GaugeSample } from "@/lib/metrics";
import { getAssetCacheStats } from "@/storage/assets";

/**
 * Authenticated Prometheus exposition endpoint (text/plain v0.0.4).
 *
 * The HTTPRoute exposes `/` publicly on exam.meirong.dev, so this route must
 * never be unauthenticated: callers must present either a valid
 * `Authorization: Bearer <METRICS_TOKEN>` header (for Prometheus scraping)
 * or an active admin session cookie.
 */
export async function GET(req: Request) {
  await connection();

  const authorized =
    metricsTokenMatches(req.headers.get("authorization"), process.env.METRICS_TOKEN) || (await isAdmin());
  if (!authorized) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "WWW-Authenticate": 'Bearer realm="metrics"', "Cache-Control": "no-store" },
    });
  }

  const mem = process.memoryUsage();
  const gauges: GaugeSample[] = [
    { name: "process_resident_memory_bytes", help: "Resident memory size in bytes.", samples: [{ value: mem.rss }] },
    { name: "nodejs_heap_used_bytes", help: "Process heap space used in bytes.", samples: [{ value: mem.heapUsed }] },
    { name: "nodejs_heap_total_bytes", help: "Process heap space total in bytes.", samples: [{ value: mem.heapTotal }] },
    { name: "process_uptime_seconds", help: "Node.js process uptime in seconds.", samples: [{ value: Math.floor(process.uptime()) }] },
  ];

  const pool = getDbPoolStats();
  if (pool) {
    gauges.push({
      name: "exam_db_pool_connections",
      help: "PostgreSQL connection pool count by state.",
      samples: [
        { labels: { state: "total" }, value: pool.total },
        { labels: { state: "idle" }, value: pool.idle },
        { labels: { state: "waiting" }, value: pool.waiting },
      ],
    });
  }

  const entries: GaugeSample["samples"] = [];
  const hits: GaugeSample["samples"] = [];
  const misses: GaugeSample["samples"] = [];
  const evictions: GaugeSample["samples"] = [];
  const pushCache = (cache: string, s: { entries: number; hits: number; misses: number; evictions: number }) => {
    entries.push({ labels: { cache }, value: s.entries });
    hits.push({ labels: { cache }, value: s.hits });
    misses.push({ labels: { cache }, value: s.misses });
    evictions.push({ labels: { cache }, value: s.evictions });
  };

  const assetCache = getAssetCacheStats();
  if (assetCache) {
    pushCache("assets", assetCache);
    gauges.push(
      { name: "exam_asset_cache_bytes", help: "Current bytes stored in the in-memory asset cache.", samples: [{ value: assetCache.bytes }] },
      { name: "exam_asset_cache_max_bytes", help: "Maximum bytes allowed in the in-memory asset cache.", samples: [{ value: assetCache.maxBytes }] },
    );
  }

  try {
    const db = await getDb();
    const content = getContentCacheStats(db);
    if (content) {
      pushCache("papers", content.papers);
      pushCache("published_papers", content.publishedPapers);
      pushCache("published_slugs", content.publishedSlugs);
    }
    const students = getActiveStudentCacheStats(db);
    if (students) pushCache("active_students", students);

    const drafts = await countDraftsByStatus(db);
    gauges.push({
      name: "exam_ai_draft_queue_size",
      help: "Number of writing_ai_drafts rows by status.",
      samples: [
        { labels: { status: "pending" }, value: drafts.pending },
        { labels: { status: "running" }, value: drafts.running },
        { labels: { status: "done" }, value: drafts.done },
        { labels: { status: "failed" }, value: drafts.failed },
      ],
    });
  } catch (e) {
    // Never fail the metrics scrape when the database is unavailable; still expose process/cache/error metrics.
    logger.error("metrics_db_scrape_failed", serializeError(e));
  }

  if (entries.length > 0) {
    gauges.push(
      { name: "exam_cache_entries", help: "Current entries in process-local caches.", samples: entries },
      { name: "exam_cache_hits_total", help: "Total process-local cache hits.", type: "counter", samples: hits },
      { name: "exam_cache_misses_total", help: "Total process-local cache misses.", type: "counter", samples: misses },
      { name: "exam_cache_evictions_total", help: "Total process-local cache evictions.", type: "counter", samples: evictions },
    );
  }

  return new Response(renderAllMetrics(gauges), {
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
