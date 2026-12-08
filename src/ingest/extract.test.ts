import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DraftPart, extractKeySheet, extractTest, mapParts, PartMap, SuggestedAnswers } from "./extract";
import { KeySheet } from "./key";
import type { LlmClient, LlmPart } from "@/llm/client";
import type { RenderedPage } from "./render";
import { TestDocument } from "@/schema/content";

const pages: RenderedPage[] = [1, 2].map((page) => ({ page, png: Buffer.from(`png-${page}`), width: 100, height: 100 }));

type Call = { schema: z.ZodType; system: string; content: LlmPart[] };

/** A model that answers each schema with a canned reply and records what it was asked. */
function fakeModel(replies: Map<z.ZodType, unknown>) {
  const calls: Call[] = [];
  const client: LlmClient = {
    description: "fake @ test",
    model: "fake",
    async parse(schema, system, content) {
      calls.push({ schema, system, content });
      if (!replies.has(schema)) throw new Error("unexpected schema");
      return schema.parse(replies.get(schema)) as never;
    },
  };
  return { client, calls };
}

const partMap = {
  parts: [{ paper: "reading_writing", part: 1, firstQuestion: 1, lastQuestion: 1, pages: [1, 2], durationMin: 60 }],
};

const draftPart = {
  instructions: "Choose the correct answer.",
  context: null,
  stimulus: { kind: "none", title: null, body: null, texts: null, leftHeading: null, rightHeading: null, options: null },
  example: null,
  items: [
    {
      number: 1,
      type: "mcq",
      sourcePage: 1,
      stem: "What time does the shop close?",
      image: null,
      imageText: null,
      options: [
        { key: "A", text: "5 pm", image: null },
        { key: "B", text: "6 pm", image: null },
        { key: "C", text: "7 pm", image: null },
      ],
      label: null,
      suffix: null,
      task: null,
      taskImages: null,
      minWords: null,
      uncertain: false,
      note: null,
    },
  ],
};

describe("model schemas", () => {
  it("can all be described as JSON Schema, which the client sends to the server", () => {
    for (const schema of [PartMap, DraftPart, SuggestedAnswers, KeySheet]) {
      expect(() => z.toJSONSchema(schema)).not.toThrow();
    }
  });
});

describe("extraction calls", () => {
  it("send every page as a labelled image together with the prompt for that step", async () => {
    const { client, calls } = fakeModel(new Map<z.ZodType, unknown>([[PartMap, partMap]]));
    await mapParts(client, pages);

    expect(calls).toHaveLength(1);
    expect(calls[0].system).toContain("Cambridge A2 Key");
    const kinds = calls[0].content.map((p) => p.type);
    expect(kinds.filter((k) => k === "image")).toHaveLength(2);
    expect(calls[0].content[0]).toEqual({ type: "text", text: "Page 1:" });
    expect(calls[0].content[1]).toEqual({ type: "image", mediaType: "image/png", base64: Buffer.from("png-1").toString("base64") });
  });

  it("validate the printed answer key again after the model returns it", async () => {
    const sheet = { testNumber: 1, papers: [{ kind: "reading_writing", answers: [{ number: 1, accepted: ["B"] }] }], writing: [] };
    const { client } = fakeModel(new Map<z.ZodType, unknown>([[KeySheet, sheet]]));
    await expect(extractKeySheet(client, pages)).resolves.toMatchObject({ testNumber: 1, papers: [{ kind: "reading_writing" }] });

    const bad = fakeModel(new Map<z.ZodType, unknown>([[KeySheet, { ...sheet, papers: [{ kind: "reading_writing", answers: [{ number: 1, accepted: [] }] }] }]]));
    await expect(extractKeySheet(bad.client, pages)).rejects.toThrow();
  });
});

describe("extractTest", () => {
  const suggestions = { answers: [{ number: 1, answer: "b", confident: false }] };

  it("maps parts, extracts each one and records unsure suggestions for review", async () => {
    const { client, calls } = fakeModel(
      new Map<z.ZodType, unknown>([
        [PartMap, partMap],
        [DraftPart, draftPart],
        [SuggestedAnswers, suggestions],
      ]),
    );
    const progress: string[] = [];
    const doc = await extractTest(client, pages, { slug: "demo", title: "Demo", sourceFile: "demo.pdf", suggest: true, log: (m) => progress.push(m) });

    expect(calls.map((c) => c.schema)).toEqual([PartMap, DraftPart, SuggestedAnswers]);
    expect(progress[0]).toMatch(/mapping parts/);

    const paper = doc.papers[0];
    expect(paper).toMatchObject({ kind: "reading_writing", durationMin: 60 });
    const item = paper.parts[0].items[0];
    expect(item.answer).toEqual({ kind: "choice", correct: "B" });
    expect(item.answerSource).toBe("ai_suggested");
    expect(item.needsReview).toBe(true);
    expect(item.reviewNote).toContain("AI 不确定");
    expect(TestDocument.safeParse(doc).success).toBe(true);
  });

  it("does not ask for suggested answers when told not to", async () => {
    const { client, calls } = fakeModel(
      new Map<z.ZodType, unknown>([
        [PartMap, partMap],
        [DraftPart, draftPart],
      ]),
    );
    const doc = await extractTest(client, pages, { slug: "demo", title: "Demo", sourceFile: "demo.pdf", suggest: false });

    expect(calls.map((c) => c.schema)).toEqual([PartMap, DraftPart]);
    expect(doc.papers[0].parts[0].items[0].answer ?? null).toBeNull();
  });
});
