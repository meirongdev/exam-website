import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({ redirect: () => { throw new Error("redirect"); } }));

beforeAll(() => {
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
});

describe("session tokens", () => {
  it("admin tokens verify until they expire and reject tampering", async () => {
    const { createSessionToken, verifySessionToken } = await import("./admin");
    const t = createSessionToken(1_000);
    expect(verifySessionToken(t, 2_000)).toBe(true);
    expect(verifySessionToken(t, 1_000 + 8 * 24 * 3600 * 1000)).toBe(false);
    expect(verifySessionToken(t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), 2_000)).toBe(false);
  });

  it("student tokens carry the id and cannot be re-targeted", async () => {
    const { createStudentToken, verifyStudentToken } = await import("./student");
    const t = createStudentToken(7, 1_000);
    expect(verifyStudentToken(t, 2_000)).toBe(7);
    const [, exp, mac] = t.split(".");
    expect(verifyStudentToken(`8.${exp}.${mac}`, 2_000)).toBeNull();
    expect(verifyStudentToken(t, 1_000 + 31 * 24 * 3600 * 1000)).toBeNull();
    expect(verifyStudentToken("garbage", 2_000)).toBeNull();
  });

  it("an admin token is not a student token", async () => {
    const { createSessionToken } = await import("./admin");
    const { verifyStudentToken } = await import("./student");
    expect(verifyStudentToken(createSessionToken(1_000), 2_000)).toBeNull();
  });
});
