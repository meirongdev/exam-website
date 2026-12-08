import { z } from "zod";

/**
 * Content schema for exam papers. Single source of truth for the import
 * pipeline, the database JSON columns and the UI.
 * See docs/system-design.md §3 and §8.
 */

export const PAPER_KINDS = ["reading_writing", "listening"] as const;
export const PaperKind = z.enum(PAPER_KINDS);
export type PaperKind = z.infer<typeof PaperKind>;

export const ITEM_TYPES = [
  "mcq", // text options (R&W P1–3, Listening P3–4)
  "mcq_image", // picture options (Listening P1)
  "cloze_select", // choose a word for a gap in the part text (R&W P4)
  "cloze_text", // type one word into a gap in the part text (R&W P5)
  "gap_text", // type a word/number/date/time into a form gap (Listening P2)
  "matching", // pick from the part's shared option list A–H (Listening P5)
  "writing", // free writing, marked by a teacher (R&W P6–7)
] as const;
export const ItemType = z.enum(ITEM_TYPES);
export type ItemType = z.infer<typeof ItemType>;

export const ANSWER_SOURCES = ["answer_key", "ai_suggested", "admin"] as const;
export const AnswerSource = z.enum(ANSWER_SOURCES);
export type AnswerSource = z.infer<typeof AnswerSource>;

/** A rectangular region of a source page, as fractions (0–1) of page width/height. */
export const Crop = z.object({
  page: z.number().int().min(1),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().gt(0).max(1),
  h: z.number().gt(0).max(1),
  /** Stored asset path once the crop has been rendered (relative to the assets dir). */
  asset: z.string().nullable().default(null),
});
export type Crop = z.infer<typeof Crop>;

export const OptionKey = z.string().regex(/^[A-H]$/);

export const TextOption = z.object({ key: OptionKey, text: z.string().min(1) });
export const ImageOption = z.object({ key: OptionKey, image: Crop });

// ---------------------------------------------------------------------------
// Item prompts (what the student sees). Gaps in part text are written as
// `{{n}}` where n is the item number.
// ---------------------------------------------------------------------------

export const McqPrompt = z.object({
  type: z.literal("mcq"),
  stem: z.string().nullable().default(null),
  /** Picture/notice shown with the question (e.g. R&W Part 1 notices). */
  image: Crop.nullable().default(null),
  /** Transcription of the image text, for accessibility and review. */
  imageText: z.string().nullable().default(null),
  options: z.array(TextOption).min(2),
});

export const McqImagePrompt = z.object({
  type: z.literal("mcq_image"),
  stem: z.string().min(1),
  options: z.array(ImageOption).min(2),
});

export const ClozeSelectPrompt = z.object({
  type: z.literal("cloze_select"),
  options: z.array(TextOption).min(2),
});

export const ClozeTextPrompt = z.object({ type: z.literal("cloze_text") });

export const GapTextPrompt = z.object({
  type: z.literal("gap_text"),
  /** Field label in the form, e.g. "Time last tour starts:". */
  label: z.string().nullable().default(null),
  /** Text printed after the gap, e.g. "p.m.". */
  suffix: z.string().nullable().default(null),
});

export const MatchingPrompt = z.object({
  type: z.literal("matching"),
  /** The left-hand entry, e.g. "dining room". Options come from the part stimulus. */
  stem: z.string().min(1),
});

export const WritingPrompt = z.object({
  type: z.literal("writing"),
  task: z.string().min(1),
  images: z.array(Crop).default([]),
  minWords: z.number().int().positive(),
});

export const ItemPrompt = z.discriminatedUnion("type", [
  McqPrompt,
  McqImagePrompt,
  ClozeSelectPrompt,
  ClozeTextPrompt,
  GapTextPrompt,
  MatchingPrompt,
  WritingPrompt,
]);
export type ItemPrompt = z.infer<typeof ItemPrompt>;

// ---------------------------------------------------------------------------
// Answer keys (never sent to students before they submit)
// ---------------------------------------------------------------------------

export const TEXT_FORMATS = ["word", "number", "time", "date"] as const;
export const TextFormat = z.enum(TEXT_FORMATS);
export type TextFormat = z.infer<typeof TextFormat>;

export const ChoiceAnswer = z.object({ kind: z.literal("choice"), correct: OptionKey });
export const TextAnswer = z.object({
  kind: z.literal("text"),
  /** Every accepted spelling/format, written out explicitly. */
  accepted: z.array(z.string().trim().min(1)).min(1),
  format: TextFormat.default("word"),
});
export const RubricAnswer = z.object({
  kind: z.literal("rubric"),
  notes: z.string().nullable().default(null),
  modelAnswer: z.string().nullable().default(null),
});
export const AnswerKey = z.discriminatedUnion("kind", [ChoiceAnswer, TextAnswer, RubricAnswer]);
export type AnswerKey = z.infer<typeof AnswerKey>;

export const ANSWER_KIND_FOR_TYPE: Record<ItemType, AnswerKey["kind"]> = {
  mcq: "choice",
  mcq_image: "choice",
  cloze_select: "choice",
  matching: "choice",
  cloze_text: "text",
  gap_text: "text",
  writing: "rubric",
};

// ---------------------------------------------------------------------------
// Items, parts, papers, tests
// ---------------------------------------------------------------------------

export const Item = z
  .object({
    number: z.number().int().min(1),
    prompt: ItemPrompt,
    answer: AnswerKey.nullable().default(null),
    answerSource: AnswerSource.nullable().default(null),
    points: z.number().int().min(0).default(1),
    needsReview: z.boolean().default(false),
    reviewNote: z.string().nullable().default(null),
    sourcePage: z.number().int().min(1).nullable().default(null),
    explanation: z.string().nullable().default(null),
  })
  .superRefine((item, ctx) => {
    if (item.answer && item.answer.kind !== ANSWER_KIND_FOR_TYPE[item.prompt.type]) {
      ctx.addIssue({
        code: "custom",
        path: ["answer", "kind"],
        message: `${item.prompt.type} needs a "${ANSWER_KIND_FOR_TYPE[item.prompt.type]}" answer`,
      });
    }
    if (item.answer && !item.answerSource) {
      ctx.addIssue({ code: "custom", path: ["answerSource"], message: "answer without answerSource" });
    }
  });
export type Item = z.infer<typeof Item>;

export const Stimulus = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }),
  /** One text (article, cloze passage with `{{n}}` gaps, form with gaps). Markdown. */
  z.object({ kind: z.literal("text"), title: z.string().nullable().default(null), body: z.string().min(1) }),
  /** Several labelled texts (R&W Part 2: A, B, C). */
  z.object({
    kind: z.literal("texts"),
    texts: z.array(z.object({ key: OptionKey, title: z.string(), body: z.string().min(1) })).min(2),
  }),
  /** Shared option list for matching (Listening Part 5). */
  z.object({
    kind: z.literal("options"),
    leftHeading: z.string().nullable().default(null),
    rightHeading: z.string().nullable().default(null),
    options: z.array(TextOption).min(2),
  }),
]);
export type Stimulus = z.infer<typeof Stimulus>;

export const PartExample = z.object({
  /** How the example is shown, e.g. "0  garden" or "Welcome (0) ... my blog". */
  text: z.string().min(1),
  answer: z.string().min(1),
});

export const MAX_AUDIO_PLAYS = 3;

export const Part = z.object({
  number: z.number().int().min(1),
  instructions: z.string().min(1),
  /** Context line for listening parts, e.g. "You will hear a man giving information about…". */
  context: z.string().nullable().default(null),
  sourcePages: z.array(z.number().int().min(1)).min(1),
  stimulus: Stimulus.default({ kind: "none" }),
  example: PartExample.nullable().default(null),
  audioAsset: z.string().nullable().default(null),
  /**
   * Plays allowed in exam mode. 1 when the recording already contains its own repeat (the
   * synthesized listening audio does), 2 for a recording that is played through once.
   */
  audioPlays: z.number().int().min(1).max(MAX_AUDIO_PLAYS).default(1),
  items: z.array(Item).min(1),
});
export type Part = z.infer<typeof Part>;

export const Paper = z.object({
  kind: PaperKind,
  durationMin: z.number().int().positive(),
  parts: z.array(Part).min(1),
});
export type Paper = z.infer<typeof Paper>;

/** The full document produced by the import pipeline. */
export const TestDocument = z.object({
  slug: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  source: z.object({ file: z.string(), pageCount: z.number().int().positive() }),
  papers: z.array(Paper).min(1),
});
export type TestDocument = z.infer<typeof TestDocument>;
export type TestDocumentInput = z.input<typeof TestDocument>;
