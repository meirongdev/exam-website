import { describe, expect, it } from "vitest";
import { clearPending, readPending, recordPending, settlePending, unsynced, type StorageLike } from "./pending";

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe("pending answers", () => {
  it("records changes per attempt and item, later ones overwriting earlier ones", () => {
    const s = memoryStorage();
    recordPending(s, 1, 10, { value: "a" });
    recordPending(s, 1, 10, { value: "ab" });
    recordPending(s, 1, 10, { flagged: true });
    recordPending(s, 1, 11, { value: "x" });
    recordPending(s, 2, 10, { value: "other attempt" });
    expect(readPending(s, 1)).toEqual({ 10: { value: "ab", flagged: true }, 11: { value: "x" } });
    expect(readPending(s, 2)).toEqual({ 10: { value: "other attempt" } });
  });

  it("settling forgets what was sent, but keeps anything newer typed meanwhile", () => {
    const s = memoryStorage();
    recordPending(s, 1, 10, { value: "ab", flagged: true });
    recordPending(s, 1, 10, { value: "abc" }); // typed while "ab" was in flight
    settlePending(s, 1, 10, { value: "ab" });
    expect(readPending(s, 1)).toEqual({ 10: { value: "abc", flagged: true } });
    settlePending(s, 1, 10, { value: "abc", flagged: true });
    expect(readPending(s, 1)).toEqual({});
    expect(s.data.size).toBe(0); // no empty leftovers
  });

  it("an emptied answer is a real change, not 'nothing pending'", () => {
    const s = memoryStorage();
    recordPending(s, 1, 10, { value: "" });
    expect(readPending(s, 1)).toEqual({ 10: { value: "" } });
  });

  it("clear removes everything for the attempt only", () => {
    const s = memoryStorage();
    recordPending(s, 1, 10, { value: "a" });
    recordPending(s, 2, 10, { value: "b" });
    clearPending(s, 1);
    expect(readPending(s, 1)).toEqual({});
    expect(readPending(s, 2)).toEqual({ 10: { value: "b" } });
  });

  it("survives corrupt data, wrong shapes, missing storage and storage that throws", () => {
    const s = memoryStorage();
    s.data.set("exam:pending:1", "{not json");
    expect(readPending(s, 1)).toEqual({});
    s.data.set("exam:pending:1", JSON.stringify({ 10: { value: 5 }, x: { value: "a" }, 11: "no", 12: { value: "ok", extra: 1 } }));
    expect(readPending(s, 1)).toEqual({ 12: { value: "ok" } });
    expect(readPending(null, 1)).toEqual({});
    expect(() => recordPending(null, 1, 10, { value: "a" })).not.toThrow();
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => recordPending(broken, 1, 10, { value: "a" })).not.toThrow();
    expect(() => clearPending(broken, 1)).not.toThrow();
  });
});

describe("unsynced", () => {
  const server = {
    10: { value: "B", flagged: false, checked: null },
    11: { value: null, flagged: true, checked: null },
    12: { value: "A", flagged: false, checked: { status: "incorrect" } },
  };

  it("keeps only what differs from the server", () => {
    expect(
      unsynced({ 10: { value: "B", flagged: true }, 11: { value: "", flagged: true }, 13: { value: "new" } }, server),
    ).toEqual({ 10: { flagged: true }, 13: { value: "new" } });
  });

  it("treats an empty answer and no answer as the same", () => {
    expect(unsynced({ 11: { value: "" } }, server)).toEqual({});
    expect(unsynced({ 10: { value: "" } }, server)).toEqual({ 10: { value: "" } });
  });

  it("drops values for items already checked, but still restores their flag", () => {
    expect(unsynced({ 12: { value: "C", flagged: true } }, server)).toEqual({ 12: { flagged: true } });
  });
});
