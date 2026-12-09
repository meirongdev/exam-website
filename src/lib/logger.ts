/**
 * Lightweight zero-dependency structured JSON logger.
 *
 * Emits one JSON object per line to stdout/stderr so Loki (`| json`) can index
 * event names, request IDs, durations and error codes directly. Never pass
 * secrets, cookies, passwords, answer keys, or student essay text in `fields`.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFieldValue = string | number | boolean | null | undefined;
export type LogFields = Record<string, LogFieldValue>;

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_MESSAGE_CHARS = 500;

function minRank(): number {
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
  if (raw === "silent") return 999;
  if (raw && raw in LEVEL_RANK) return LEVEL_RANK[raw as LogLevel];
  return LEVEL_RANK.info;
}

/** Extracts safe, bounded metadata from an unknown thrown value (never dumps full objects). */
export function serializeError(err: unknown): LogFields {
  if (err instanceof Error) {
    const out: LogFields = {
      errName: err.name,
      errMessage: err.message.slice(0, MAX_MESSAGE_CHARS),
    };
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") out.errCode = String(code);
    const digest = (err as { digest?: unknown }).digest;
    if (typeof digest === "string") out.digest = digest;
    return out;
  }
  return { errMessage: String(err).slice(0, MAX_MESSAGE_CHARS) };
}

export function formatLogEntry(level: LogLevel, event: string, fields?: LogFields, msg?: string): string {
  const record: Record<string, string | number | boolean | null> = {
    ts: new Date().toISOString(),
    level,
    event,
  };
  if (msg) record.msg = msg;
  if (fields) {
    for (const [k, v] of Object.entries(fields)) {
      if (v !== undefined) record[k] = v;
    }
  }
  return JSON.stringify(record);
}

function emit(level: LogLevel, event: string, fields?: LogFields, msg?: string): void {
  if (LEVEL_RANK[level] < minRank()) return;
  const line = formatLogEntry(level, event, fields, msg);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  debug: (event: string, fields?: LogFields, msg?: string) => emit("debug", event, fields, msg),
  info: (event: string, fields?: LogFields, msg?: string) => emit("info", event, fields, msg),
  warn: (event: string, fields?: LogFields, msg?: string) => emit("warn", event, fields, msg),
  error: (event: string, fields?: LogFields, msg?: string) => emit("error", event, fields, msg),
};
