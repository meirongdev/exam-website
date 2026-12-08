import { describe, expect, it } from "vitest";
import type { LlmClient, LlmPart } from "@/llm/client";
import type { RenderedPage } from "@/ingest/render";
import { extractPrompt, extractScript, extractScriptPart } from "./extract";

const pages: RenderedPage[] = [{ page: 1, png: Buffer.from("png"), width: 10, height: 10 }, { page: 2, png: Buffer.from("png2"), width: 10, height: 10 }];

const reply = (part: number, extra: Record<string, unknown> = {}) => ({
  testNumber: 7,
  part: { number: part, structure: "continuous", blocks: [{ question: null, example: false, turns: [{ speaker: "Man", gender: "m", text: `Part ${part} text.` }] }] },
  ...extra,
});

function fakeClient(handler: (system: string, content: LlmPart[], n: number) => unknown): LlmClient & { calls: { system: string; content: LlmPart[] }[] } {
  const calls: { system: string; content: LlmPart[] }[] = [];
  return {
    description: "fake",
    model: "fake",
    calls,
    parse: async (_schema, system, content) => {
      calls.push({ system, content });
      return handler(system, content, calls.length) as never;
    },
  };
}

describe("extract prompt", () => {
  it("names the Part it is for, in every place", () => {
    const p = extractPrompt(3);
    expect(p).not.toContain("{{part}}");
    expect(p).toContain("Transcribe only Part 3 ");
    expect(p).toContain("`part.number`: 3.");
  });

  it("tells the model to mark what it cannot read rather than guess", () => {
    expect(extractPrompt(1)).toContain("[unclear]");
  });
});

describe("extractScriptPart", () => {
  it("sends every page as an image with its number, and the request", async () => {
    const client = fakeClient(() => reply(2));
    await extractScriptPart(client, pages, 2);
    const { system, content } = client.calls[0];
    expect(system).toContain("Part 2");
    expect(content.map((c) => (c.type === "text" ? c.text : "image"))).toEqual(["Page 1:", "image", "Page 2:", "image", "Transcribe Part 2 of the listening recording."]);
  });

  it("refuses an answer about another Part", async () => {
    await expect(extractScriptPart(fakeClient(() => reply(4)), pages, 2)).rejects.toThrow("asked for Part 2, the model returned Part 4");
  });

  it("refuses a reply that does not match the schema", async () => {
    await expect(extractScriptPart(fakeClient(() => ({ testNumber: 1, part: { number: 2, structure: "continuous", blocks: [] } })), pages, 2)).rejects.toThrow();
  });
});

describe("extractScript", () => {
  it("asks once per Part, in order, and reports progress", async () => {
    const seen: number[] = [];
    const client = fakeClient((system) => reply(Number(/Transcribe only Part (\d)/.exec(system)![1])));
    const script = await extractScript(client, pages, [1, 2, 3], (n) => seen.push(n));
    expect(client.calls).toHaveLength(3);
    expect(script.parts.map((p) => p.number)).toEqual([1, 2, 3]);
    expect(script.testNumber).toBe(7);
    expect(seen).toEqual([1, 2, 3]);
  });

  it("stops at the Part that fails, and says which", async () => {
    const client = fakeClient((system, _c, n) => {
      if (n === 2) throw new Error("model output did not match the schema");
      return reply(Number(/Transcribe only Part (\d)/.exec(system)![1]));
    });
    await expect(extractScript(client, pages, [1, 2, 3])).rejects.toThrow("Part 2: model output did not match the schema");
    expect(client.calls).toHaveLength(2);
  });

  it("keeps the first test number it finds", async () => {
    const client = fakeClient((system, _c, n) => ({ ...reply(Number(/Transcribe only Part (\d)/.exec(system)![1])), testNumber: n === 1 ? null : 5 }));
    expect((await extractScript(client, pages, [1, 2])).testNumber).toBe(5);
  });
});
