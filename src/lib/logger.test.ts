import { afterEach, describe, expect, it, vi } from "vitest";
import { formatLogEntry, logger, serializeError } from "./logger";

describe("formatLogEntry", () => {
  it("emits valid single-line JSON and omits undefined fields", () => {
    const line = formatLogEntry("info", "attempt_submitted", { attemptId: 12, mode: "exam", empty: undefined, ok: true }, "submitted");
    expect(line).not.toContain("\n");
    const parsed = JSON.parse(line);
    expect(parsed).toMatchObject({
      level: "info",
      event: "attempt_submitted",
      msg: "submitted",
      attemptId: 12,
      mode: "exam",
      ok: true,
    });
    expect("empty" in parsed).toBe(false);
    expect(typeof parsed.ts).toBe("string");
  });
});

describe("serializeError", () => {
  it("extracts name, bounded message, code, and Next.js digest", () => {
    const err = Object.assign(new Error("x".repeat(600)), { code: "23505", digest: "NEXT_123" });
    const out = serializeError(err);
    expect(out.errName).toBe("Error");
    expect(String(out.errMessage).length).toBe(500);
    expect(out.errCode).toBe("23505");
    expect(out.digest).toBe("NEXT_123");
  });

  it("handles non-Error values safely", () => {
    expect(serializeError("plain failure")).toEqual({ errMessage: "plain failure" });
    expect(serializeError(42)).toEqual({ errMessage: "42" });
  });
});

describe("logger level filtering", () => {
  const prevLevel = process.env.LOG_LEVEL;

  afterEach(() => {
    if (prevLevel === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = prevLevel;
    vi.restoreAllMocks();
  });

  it("filters below LOG_LEVEL and routes to stdout/warn/error", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    process.env.LOG_LEVEL = "warn";
    logger.debug("dbg");
    logger.info("inf");
    logger.warn("wrn", { n: 1 });
    logger.error("err", { n: 2 });

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(warnSpy.mock.calls[0][0] as string)).toMatchObject({ level: "warn", event: "wrn", n: 1 });
    expect(errSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(errSpy.mock.calls[0][0] as string)).toMatchObject({ level: "error", event: "err", n: 2 });
  });

  it("suppresses all output when LOG_LEVEL=silent", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.LOG_LEVEL = "silent";
    logger.error("err");
    expect(errSpy).not.toHaveBeenCalled();
  });
});
