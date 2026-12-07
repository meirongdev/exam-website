import { afterEach, describe, expect, it, vi } from "vitest";
import { appTimeZone, DEFAULT_TIME_ZONE, formatDateTime } from "./time";

afterEach(() => vi.unstubAllEnvs());

describe("formatDateTime", () => {
  it("defaults to Singapore time, not the server's UTC", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Asia/Singapore");
    expect(appTimeZone()).toBe("Asia/Singapore");
    expect(formatDateTime(new Date("2026-12-07T08:30:00Z"))).toBe("12/7 16:30");
  });

  it("rolls over to the next day and prints midnight as 00, not 24", () => {
    expect(formatDateTime(new Date("2026-12-07T16:05:00Z"))).toBe("12/8 00:05");
  });

  it("can be switched with APP_TIME_ZONE", () => {
    vi.stubEnv("APP_TIME_ZONE", "America/New_York");
    expect(appTimeZone()).toBe("America/New_York");
    expect(formatDateTime(new Date("2026-12-07T08:30:00Z"))).toBe("12/7 03:30");
  });

  it("falls back to Singapore when APP_TIME_ZONE is blank or not a zone", () => {
    vi.stubEnv("APP_TIME_ZONE", "Not/AZone");
    expect(appTimeZone()).toBe("Asia/Singapore");
    expect(formatDateTime(new Date("2026-12-07T08:30:00Z"))).toBe("12/7 16:30");
    vi.stubEnv("APP_TIME_ZONE", "  ");
    expect(appTimeZone()).toBe("Asia/Singapore");
  });

  it("shows a dash for a missing time", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined)).toBe("—");
  });
});
