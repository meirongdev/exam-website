import { describe, expect, it } from "vitest";
import { Counter, Histogram, metricsTokenMatches, renderAllMetrics, renderGauge } from "./metrics";

describe("Counter", () => {
  it("increments per label set, preserves label order, and escapes special characters", () => {
    const c = new Counter("test_requests_total", "Test counter.", ["role", "outcome"] as const);
    c.inc({ outcome: "ok", role: "student" });
    c.inc({ role: "student", outcome: "ok" }, 2);
    c.inc({ role: 'a"b\\c\nd', outcome: "err" });

    expect(c.render()).toEqual([
      "# HELP test_requests_total Test counter.",
      "# TYPE test_requests_total counter",
      'test_requests_total{role="student",outcome="ok"} 3',
      'test_requests_total{role="a\\"b\\\\c\\nd",outcome="err"} 1',
    ]);

    c.reset();
    expect(c.render()).toHaveLength(2);
  });
});

describe("Histogram", () => {
  it("accumulates cumulative buckets, +Inf, sum, and count while ignoring invalid samples", () => {
    const h = new Histogram("test_latency_seconds", "Latency.", ["op"] as const, [0.1, 0.5, 1]);
    h.observe({ op: "save" }, 0.05);
    h.observe({ op: "save" }, 0.4);
    h.observe({ op: "save" }, 2.0);
    h.observe({ op: "save" }, -1);
    h.observe({ op: "save" }, Number.NaN);

    expect(h.render()).toEqual([
      "# HELP test_latency_seconds Latency.",
      "# TYPE test_latency_seconds histogram",
      'test_latency_seconds_bucket{op="save",le="0.1"} 1',
      'test_latency_seconds_bucket{op="save",le="0.5"} 2',
      'test_latency_seconds_bucket{op="save",le="1"} 2',
      'test_latency_seconds_bucket{op="save",le="+Inf"} 3',
      'test_latency_seconds_sum{op="save"} 2.45',
      'test_latency_seconds_count{op="save"} 3',
    ]);
  });
});

describe("renderGauge & renderAllMetrics", () => {
  it("renders Prometheus v0.0.4 exposition text with trailing newline", () => {
    const lines = renderGauge({
      name: "exam_db_pool_connections",
      help: "Pool connections.",
      samples: [{ labels: { state: "idle" }, value: 4 }],
    });
    expect(lines).toEqual([
      "# HELP exam_db_pool_connections Pool connections.",
      "# TYPE exam_db_pool_connections gauge",
      'exam_db_pool_connections{state="idle"} 4',
    ]);

    const body = renderAllMetrics([{ name: "process_uptime_seconds", help: "Uptime.", samples: [{ value: 12 }] }]);
    expect(body).toContain("# TYPE exam_action_total counter");
    expect(body).toContain("process_uptime_seconds 12");
    expect(body.endsWith("\n")).toBe(true);
  });
});

describe("metricsTokenMatches", () => {
  const token = "metrics-secret-token-123456";

  it("accepts a matching Bearer token (case-insensitive scheme)", () => {
    expect(metricsTokenMatches(`Bearer ${token}`, token)).toBe(true);
    expect(metricsTokenMatches(`bearer ${token}`, `  ${token}  `)).toBe(true);
  });

  it("rejects missing, malformed, mismatched, or too-short configured tokens", () => {
    expect(metricsTokenMatches(null, token)).toBe(false);
    expect(metricsTokenMatches("", token)).toBe(false);
    expect(metricsTokenMatches(`Basic ${token}`, token)).toBe(false);
    expect(metricsTokenMatches(`Bearer ${token}-wrong`, token)).toBe(false);
    expect(metricsTokenMatches("Bearer short-token", "short-token")).toBe(false);
    expect(metricsTokenMatches(`Bearer ${token}`, undefined)).toBe(false);
  });
});
