import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AttemptError } from "@/attempts/errors";
import { DuplicateUsernameError } from "@/attempts/students";
import type { Db } from "@/db";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  requireAdmin: vi.fn(),
  requireStudent: vi.fn(),
  getDb: vi.fn(),
  unstableRethrow: vi.fn(),
}));

vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("next/navigation", () => ({ unstable_rethrow: mocks.unstableRethrow }));
vi.mock("@/auth/admin", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/auth/student", () => ({ requireStudent: mocks.requireStudent }));
vi.mock("@/db", () => ({ getDb: mocks.getDb }));

import { adminAction, studentAction } from "./action";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue(undefined);
  mocks.requireStudent.mockResolvedValue({ id: 7, username: "alice", displayName: "Alice" });
  mocks.getDb.mockResolvedValue({} as Db);
});

describe("adminAction", () => {
  it("runs auth, returns success message, and refreshes when requested", async () => {
    const res = await adminAction(async () => "已保存", { refresh: true });
    expect(res).toEqual({ ok: true, message: "已保存" });
    expect(mocks.requireAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when handler returns an explicit error result", async () => {
    const res = await adminAction(async () => ({ ok: false, error: "试卷不存在" }), { refresh: true });
    expect(res).toEqual({ ok: false, error: "试卷不存在" });
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("formats ZodError, AttemptError, and DuplicateUsernameError", async () => {
    const schema = z.object({ score: z.number().min(0, "不能为负") });
    expect(await adminAction(async () => { schema.parse({ score: -1 }); })).toEqual({ ok: false, error: "不能为负", retryable: false });
    expect(await adminAction(async () => { schema.parse({ score: -1 }); }, { showZodPath: true })).toEqual({
      ok: false,
      error: "score: 不能为负",
      retryable: false,
    });
    expect(await adminAction(async () => { throw new AttemptError("尚未交卷"); })).toEqual({ ok: false, error: "尚未交卷", retryable: false });
    expect(await adminAction(async () => { throw new DuplicateUsernameError("用户名已存在"); })).toEqual({
      ok: false,
      error: "用户名已存在",
      retryable: false,
    });
  });

  it("logs unexpected errors as structured JSON and marks them retryable", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await adminAction(async () => { throw new Error("S3 timeout"); }, { name: "save_item" })).toEqual({
      ok: false,
      error: "S3 timeout",
      retryable: true,
    });
    expect(errSpy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(errSpy.mock.calls[0][0] as string);
    expect(entry).toMatchObject({ level: "error", event: "action_failed", role: "admin", action: "save_item", errMessage: "S3 timeout" });
    errSpy.mockRestore();
  });

  it("rethrows Next.js navigation interrupts via unstable_rethrow", async () => {
    const navError = new Error("NEXT_REDIRECT");
    mocks.unstableRethrow.mockImplementationOnce((e) => { throw e; });
    await expect(adminAction(async () => { throw navError; })).rejects.toThrow("NEXT_REDIRECT");
  });
});

describe("studentAction", () => {
  it("passes current student, db, and clock and wraps return data", async () => {
    const res = await studentAction(async ({ student, now }) => {
      expect(student.id).toBe(7);
      expect(now).toBeInstanceOf(Date);
      return 123;
    });
    expect(res).toEqual({ ok: true, data: 123 });
  });

  it("maps AttemptError and ZodError, and hides unexpected internals", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await studentAction(async () => { throw new AttemptError("考试时间已到"); })).toEqual({
      ok: false,
      error: "考试时间已到",
      retryable: false,
    });
    expect(await studentAction(async () => { z.number().parse("nope"); })).toEqual({
      ok: false,
      error: "输入无效",
      retryable: false,
    });
    expect(await studentAction(async () => { throw new Error("postgres connection dropped"); })).toEqual({
      ok: false,
      error: "出错了，请稍后再试",
      retryable: true,
    });
    expect(errSpy).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });
});
