import { describe, expect, it } from "vitest";
import { isPgErrorCode } from "./errors";

describe("isPgErrorCode", () => {
  it("matches PostgreSQL SQLSTATE codes directly or in nested causes", () => {
    expect(isPgErrorCode({ code: "23505" }, "23505")).toBe(true);
    expect(isPgErrorCode(new Error("outer", { cause: { code: "23505" } }), "23505")).toBe(true);
    expect(isPgErrorCode({ cause: { cause: { code: "22P02" } } }, "22P02")).toBe(true);
  });

  it("returns false for unrelated errors or primitives", () => {
    expect(isPgErrorCode({ code: "23503" }, "23505")).toBe(false);
    expect(isPgErrorCode(new Error("boom"), "23505")).toBe(false);
    expect(isPgErrorCode(null, "23505")).toBe(false);
    expect(isPgErrorCode("23505", "23505")).toBe(false);
  });
});
