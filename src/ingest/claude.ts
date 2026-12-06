import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { RenderedPage } from "./render";
import { KeySheet } from "./key";
import {
  ANSWER_KIND_FOR_TYPE,
  ItemType,
  PaperKind,
  type AnswerKey,
  type Item,
  type ItemPrompt,
  type Part,
  type Stimulus,
  type TestDocumentInput,
  Item as ItemSchema,
  Part as PartSchema,
} from "@/schema/content";

type PartInput = z.input<typeof PartSchema>;
type ItemInput = z.input<typeof ItemSchema>;

/**
 * Turns scanned exam pages into a draft TestDocument with Claude vision.
 * Every answer produced here is a *suggestion* (answerSource = ai_suggested)
 * and must be confirmed by the admin before publishing.
 */

const MODEL = "claude-opus-5-5";
const PROMPTS_DIR = path.join(process.cwd(), "src", "ingest", "prompts");

function prompt(name: string): string {
  return fs.readFileSync(path.join(PROMPTS_DIR, `${name}.md`), "utf8");
}

// ---------------------------------------------------------------------------
// Structured-output schemas (flat, nullable — easy for the model, converted below)
// ---------------------------------------------------------------------------

const Box = z.object({ page: z.number().int(), x: z.number(), y: z.number(), w: z.number(), h: z.number() });

const PartMap = z.object({
  parts: z.array(
    z.object({
      paper: PaperKind,
      part: z.number().int(),
      firstQuestion: z.number().int(),
      lastQuestion: z.number().int(),
      pages: z.array(z.number().int()),
      durationMin: z.number().int().nullable(),
    }),
  ),
});
type PartMap = z.infer<typeof PartMap>;

const DraftItem = z.object({
  number: z.number().int(),
  type: ItemType,
  sourcePage: z.number().int(),
  stem: z.string().nullable(),
  image: Box.nullable(),
  imageText: z.string().nullable(),
  options: z.array(z.object({ key: z.string(), text: z.string().nullable(), image: Box.nullable() })).nullable(),
  label: z.string().nullable(),
  suffix: z.string().nullable(),
  task: z.string().nullable(),
  taskImages: z.array(Box).nullable(),
  minWords: z.number().int().nullable(),
  uncertain: z.boolean(),
  note: z.string().nullable(),
});

const DraftPart = z.object({
  instructions: z.string(),
  context: z.string().nullable(),
  stimulus: z.object({
    kind: z.enum(["none", "text", "texts", "options"]),
    title: z.string().nullable(),
    body: z.string().nullable(),
    texts: z.array(z.object({ key: z.string(), title: z.string(), body: z.string() })).nullable(),
    leftHeading: z.string().nullable(),
    rightHeading: z.string().nullable(),
    options: z.array(z.object({ key: z.string(), text: z.string() })).nullable(),
  }),
  example: z.object({ text: z.string(), answer: z.string() }).nullable(),
  items: z.array(DraftItem),
});
type DraftPart = z.infer<typeof DraftPart>;

const SuggestedAnswers = z.object({
  answers: z.array(z.object({ number: z.number().int(), answer: z.string(), confident: z.boolean() })),
});

// ---------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------

function imageBlocks(pages: RenderedPage[]): Anthropic.Beta.BetaContentBlockParam[] {
  return pages.flatMap((p) => [
    { type: "text" as const, text: `Page ${p.page}:` },
    { type: "image" as const, source: { type: "base64" as const, media_type: "image/png" as const, data: p.png.toString("base64") } },
  ]);
}

async function parseCall<T extends z.ZodType>(
  client: Anthropic,
  schema: T,
  system: string,
  content: Anthropic.Beta.BetaContentBlockParam[],
): Promise<z.infer<T>> {
  const res = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "high", format: zodOutputFormat(schema) },
    system,
    messages: [{ role: "user", content }],
  });
  if (res.stop_reason === "refusal") {
    throw new Error(`model refused: ${res.stop_details?.explanation ?? "no details"}`);
  }
  if (res.stop_reason === "max_tokens") throw new Error("output truncated (max_tokens)");
  if (!res.parsed_output) throw new Error("model output did not match the schema");
  return res.parsed_output as z.infer<T>;
}

export async function mapParts(client: Anthropic, pages: RenderedPage[]): Promise<PartMap> {
  return parseCall(client, PartMap, prompt("map-parts"), [
    ...imageBlocks(pages),
    { type: "text", text: "List every part in these pages." },
  ]);
}

export async function extractPart(
  client: Anthropic,
  pages: RenderedPage[],
  spec: PartMap["parts"][number],
): Promise<DraftPart> {
  return parseCall(client, DraftPart, prompt("extract-part"), [
    ...imageBlocks(pages),
    {
      type: "text",
      text: `Extract ${spec.paper === "listening" ? "Listening" : "Reading and Writing"} Part ${spec.part}, questions ${spec.firstQuestion}–${spec.lastQuestion}.`,
    },
  ]);
}

/** Read a printed answer key. Validated again by applyKey before it touches a draft. */
export async function extractKeySheet(client: Anthropic, pages: RenderedPage[]): Promise<KeySheet> {
  const sheet = await parseCall(client, KeySheet, prompt("extract-key"), [
    ...imageBlocks(pages),
    { type: "text", text: "Transcribe this answer key." },
  ]);
  return KeySheet.parse(sheet);
}

/** Independent answering pass for reading parts. Results are suggestions only. */
export async function suggestAnswers(client: Anthropic, pages: RenderedPage[], part: Part) {
  const res = await parseCall(client, SuggestedAnswers, prompt("suggest-answers"), [
    ...imageBlocks(pages),
    { type: "text", text: `The extracted part, for question numbering:\n${JSON.stringify(part)}` },
  ]);
  return res.answers;
}

// ---------------------------------------------------------------------------
// Conversion: draft → content schema input
// ---------------------------------------------------------------------------

const crop = (b: z.infer<typeof Box>) => ({ ...b, asset: null });

function toPrompt(d: z.infer<typeof DraftItem>): ItemPrompt {
  const textOptions = (d.options ?? []).map((o) => ({ key: o.key, text: o.text ?? "" }));
  switch (d.type) {
    case "mcq":
      return { type: "mcq", stem: d.stem, image: d.image ? crop(d.image) : null, imageText: d.imageText, options: textOptions };
    case "mcq_image":
      return {
        type: "mcq_image",
        stem: d.stem ?? "",
        options: (d.options ?? []).map((o) => ({ key: o.key, image: crop(o.image ?? { page: d.sourcePage, x: 0, y: 0, w: 1, h: 1 }) })),
      };
    case "cloze_select":
      return { type: "cloze_select", options: textOptions };
    case "cloze_text":
      return { type: "cloze_text" };
    case "gap_text":
      return { type: "gap_text", label: d.label, suffix: d.suffix };
    case "matching":
      return { type: "matching", stem: d.stem ?? "" };
    case "writing":
      return { type: "writing", task: d.task ?? d.stem ?? "", images: (d.taskImages ?? []).map(crop), minWords: d.minWords ?? 25 };
  }
}

function toStimulus(s: DraftPart["stimulus"]): Stimulus {
  switch (s.kind) {
    case "text":
      return { kind: "text", title: s.title, body: s.body ?? "" };
    case "texts":
      return { kind: "texts", texts: s.texts ?? [] };
    case "options":
      return { kind: "options", leftHeading: s.leftHeading, rightHeading: s.rightHeading, options: s.options ?? [] };
    case "none":
      return { kind: "none" };
  }
}

export function draftToPart(number: number, pages: number[], d: DraftPart): PartInput {
  return {
    number,
    instructions: d.instructions,
    context: d.context,
    sourcePages: pages,
    stimulus: toStimulus(d.stimulus),
    example: d.example,
    items: d.items.map(
      (i): ItemInput => ({
        number: i.number,
        prompt: toPrompt(i),
        points: i.type === "writing" ? 0 : 1,
        needsReview: i.uncertain,
        reviewNote: i.note,
        sourcePage: i.sourcePage,
      }),
    ),
  };
}

export function suggestionToAnswer(item: Pick<Item, "prompt">, answer: string): AnswerKey | null {
  const kind = ANSWER_KIND_FOR_TYPE[item.prompt.type];
  const value = answer.trim();
  if (!value) return null;
  if (kind === "choice") return /^[A-H]$/i.test(value) ? { kind: "choice", correct: value.toUpperCase() } : null;
  if (kind === "text") return { kind: "text", accepted: [value], format: "word" };
  return null;
}

export type ExtractOptions = { slug: string; title: string; sourceFile: string; suggest: boolean; log?: (msg: string) => void };

/** Full pipeline: map parts → extract each part → (optionally) suggest reading answers. */
export async function extractTest(client: Anthropic, pages: RenderedPage[], opts: ExtractOptions): Promise<TestDocumentInput> {
  const log = opts.log ?? (() => {});
  log("mapping parts…");
  const map = await mapParts(client, pages);
  const byPage = new Map(pages.map((p) => [p.page, p]));
  const papers = new Map<PaperKind, { kind: PaperKind; durationMin: number; parts: PartInput[] }>();

  for (const spec of map.parts) {
    log(`extracting ${spec.paper} part ${spec.part} (pages ${spec.pages.join(", ")})…`);
    const partPages = spec.pages.map((n) => byPage.get(n)).filter((p): p is RenderedPage => !!p);
    const draft = await extractPart(client, partPages, spec);
    const part = draftToPart(spec.part, spec.pages, draft);

    if (opts.suggest && spec.paper === "reading_writing") {
      log(`suggesting answers for part ${spec.part}…`);
      const suggestions = await suggestAnswers(client, partPages, PartSchema.parse(part));
      for (const item of part.items) {
        const s = suggestions.find((x) => x.number === item.number);
        const key = s ? suggestionToAnswer({ prompt: item.prompt as ItemPrompt }, s.answer) : null;
        if (key) {
          item.answer = key;
          item.answerSource = "ai_suggested";
          if (!s!.confident) {
            item.needsReview = true;
            item.reviewNote = [item.reviewNote, "AI 不确定此答案"].filter(Boolean).join("；");
          }
        }
      }
    }

    const paper = papers.get(spec.paper) ?? {
      kind: spec.paper,
      durationMin: spec.durationMin ?? (spec.paper === "listening" ? 30 : 60),
      parts: [],
    };
    paper.parts.push(part);
    papers.set(spec.paper, paper);
  }

  return {
    slug: opts.slug,
    title: opts.title,
    source: { file: opts.sourceFile, pageCount: pages.length },
    papers: [...papers.values()],
  };
}
