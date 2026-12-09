import { describe, expect, it } from "vitest";
import { callAction, NETWORK_ERROR } from "./client-action";

describe("callAction", () => {
  it("returns resolved action results unchanged", async () => {
    expect(await callAction(async () => ({ ok: true as const, data: 42 }))).toEqual({ ok: true, data: 42 });
    expect(await callAction(async () => ({ ok: false as const, error: "已交卷", retryable: false }))).toEqual({
      ok: false,
      error: "已交卷",
      retryable: false,
    });
    expect(await callAction(async () => undefined)).toBeUndefined();
  });

  it("normalizes transport/network rejections into a retryable failure", async () => {
    const res = await callAction(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(res).toEqual({ ok: false, error: NETWORK_ERROR, retryable: true });
  });

  it("rethrows Next.js redirect and HTTP fallback control-flow interrupts", async () => {
    const redirectErr = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/attempts/1;307;" });
    await expect(callAction(async () => { throw redirectErr; })).rejects.toBe(redirectErr);

    const notFoundErr = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    await expect(callAction(async () => { throw notFoundErr; })).rejects.toBe(notFoundErr);
  });
});
