import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Zero-dependency Prometheus exposition (v0.0.4) metrics registry.
 *
 * All label sets are strictly bounded low-cardinality enums (never user IDs,
 * attempt IDs, asset keys, or raw error messages) so time-series count stays
 * tiny and predictable inside a 640 MiB single-replica pod.
 */

export type Labels = Record<string, string>;

export type GaugeSample = {
  name: string;
  help: string;
  type?: "gauge" | "counter";
  samples: { labels?: Labels; value: number }[];
};

const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
}

function formatLabels(labels?: Labels): string {
  if (!labels) return "";
  const entries = Object.entries(labels);
  if (entries.length === 0) return "";
  return `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(",")}}`;
}

function labelKey(keys: readonly string[], labels: Labels): string {
  return keys.map((k) => `${k}=${labels[k] ?? ""}`).join("\0");
}

function orderedLabels(keys: readonly string[], labels: Labels): Labels {
  const out: Labels = {};
  for (const k of keys) out[k] = labels[k] ?? "";
  return out;
}

export class Counter<K extends string = never> {
  private readonly values = new Map<string, { labels: Labels; value: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly K[],
  ) {}

  inc(labels: Record<K, string>, delta = 1): void {
    const key = labelKey(this.labelNames, labels);
    const cur = this.values.get(key);
    if (cur) {
      cur.value += delta;
    } else {
      this.values.set(key, { labels: orderedLabels(this.labelNames, labels), value: delta });
    }
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const { labels, value } of this.values.values()) {
      lines.push(`${this.name}${formatLabels(labels)} ${value}`);
    }
    return lines;
  }

  reset(): void {
    this.values.clear();
  }
}

export class Histogram<K extends string = never> {
  private readonly series = new Map<string, { labels: Labels; counts: number[]; sum: number; count: number }>();

  constructor(
    readonly name: string,
    readonly help: string,
    readonly labelNames: readonly K[],
    readonly buckets: readonly number[] = LATENCY_BUCKETS,
  ) {}

  observe(labels: Record<K, string>, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    const key = labelKey(this.labelNames, labels);
    let entry = this.series.get(key);
    if (!entry) {
      entry = { labels: orderedLabels(this.labelNames, labels), counts: new Array<number>(this.buckets.length).fill(0), sum: 0, count: 0 };
      this.series.set(key, entry);
    }
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]) entry.counts[i] += 1;
    }
    entry.sum += value;
    entry.count += 1;
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const { labels, counts, sum, count } of this.series.values()) {
      for (let i = 0; i < this.buckets.length; i++) {
        lines.push(`${this.name}_bucket${formatLabels({ ...labels, le: String(this.buckets[i]) })} ${counts[i]}`);
      }
      lines.push(`${this.name}_bucket${formatLabels({ ...labels, le: "+Inf" })} ${count}`);
      lines.push(`${this.name}_sum${formatLabels(labels)} ${Number(sum.toFixed(6))}`);
      lines.push(`${this.name}_count${formatLabels(labels)} ${count}`);
    }
    return lines;
  }

  reset(): void {
    this.series.clear();
  }
}

export function renderGauge(g: GaugeSample): string[] {
  const lines = [`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} ${g.type ?? "gauge"}`];
  for (const s of g.samples) {
    lines.push(`${g.name}${formatLabels(s.labels)} ${s.value}`);
  }
  return lines;
}

function createMetrics() {
  return {
    actionTotal: new Counter("exam_action_total", "Total Server Actions executed by role, action and outcome.", ["role", "action", "outcome"] as const),
    actionDuration: new Histogram("exam_action_duration_seconds", "Server Action execution duration in seconds.", ["role", "action"] as const),
    authEvents: new Counter("exam_auth_events_total", "Authentication outcomes by actor and outcome.", ["actor", "outcome"] as const),
    assetRequests: new Counter("exam_asset_requests_total", "Authenticated asset HTTP requests by asset kind and status class.", ["kind", "status_class"] as const),
    assetOriginReadDuration: new Histogram("exam_asset_origin_read_duration_seconds", "Asset store (Garage S3 or local FS) read duration on cache miss.", ["kind"] as const),
    aiDraftTotal: new Counter("exam_ai_draft_total", "AI writing pre-marking worker outcomes.", ["outcome"] as const),
    aiDraftDuration: new Histogram("exam_ai_draft_duration_seconds", "AI writing pre-marking model call duration in seconds.", [] as const, [0.25, 0.5, 1, 2, 5, 10, 20, 40, 60]),
    unhandledRequestErrors: new Counter("exam_unhandled_request_errors_total", "Unhandled server errors captured by Next.js onRequestError.", ["route_type"] as const),
  };
}

export type AppMetrics = ReturnType<typeof createMetrics>;

const holder = globalThis as typeof globalThis & { __examMetrics?: AppMetrics };

export const metrics: AppMetrics = (holder.__examMetrics ??= createMetrics());

export function renderAllMetrics(dynamicGauges: GaugeSample[] = []): string {
  const blocks: string[][] = [
    metrics.actionTotal.render(),
    metrics.actionDuration.render(),
    metrics.authEvents.render(),
    metrics.assetRequests.render(),
    metrics.assetOriginReadDuration.render(),
    metrics.aiDraftTotal.render(),
    metrics.aiDraftDuration.render(),
    metrics.unhandledRequestErrors.render(),
    ...dynamicGauges.map(renderGauge),
  ];
  return `${blocks.map((b) => b.join("\n")).join("\n\n")}\n`;
}

const MIN_METRICS_TOKEN_LENGTH = 16;

/** Constant-time Bearer token check for `/api/metrics`. Requires at least 16 characters when configured. */
export function metricsTokenMatches(authHeader: string | null, configuredToken: string | undefined): boolean {
  const expected = configuredToken?.trim();
  if (!expected || expected.length < MIN_METRICS_TOKEN_LENGTH) return false;
  if (!authHeader) return false;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) return false;
  const actualHash = createHash("sha256").update(match[1]).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(actualHash, expectedHash);
}
