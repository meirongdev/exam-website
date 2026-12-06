import { boolean, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type {
  AnswerKey,
  AnswerSource,
  ItemPrompt,
  ItemType,
  PaperKind,
  Stimulus,
} from "@/schema/content";

export const tests = pgTable("tests", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  sourceFile: text("source_file").notNull(),
  pageCount: integer("page_count").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const papers = pgTable(
  "papers",
  {
    id: serial("id").primaryKey(),
    testId: integer("test_id").notNull().references(() => tests.id, { onDelete: "cascade" }),
    kind: text("kind").$type<PaperKind>().notNull(),
    durationMin: integer("duration_min").notNull(),
    status: text("status").$type<"draft" | "published">().notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("papers_test_kind").on(t.testId, t.kind)],
);

export const parts = pgTable(
  "parts",
  {
    id: serial("id").primaryKey(),
    paperId: integer("paper_id").notNull().references(() => papers.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    instructions: text("instructions").notNull(),
    context: text("context"),
    sourcePages: jsonb("source_pages").$type<number[]>().notNull(),
    stimulus: jsonb("stimulus").$type<Stimulus>().notNull(),
    example: jsonb("example").$type<{ text: string; answer: string } | null>(),
    audioAsset: text("audio_asset"),
  },
  (t) => [uniqueIndex("parts_paper_number").on(t.paperId, t.number)],
);

export const items = pgTable(
  "items",
  {
    id: serial("id").primaryKey(),
    partId: integer("part_id").notNull().references(() => parts.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    type: text("type").$type<ItemType>().notNull(),
    prompt: jsonb("prompt").$type<ItemPrompt>().notNull(),
    answer: jsonb("answer").$type<AnswerKey | null>(),
    answerSource: text("answer_source").$type<AnswerSource | null>(),
    points: integer("points").notNull().default(1),
    needsReview: boolean("needs_review").notNull().default(false),
    reviewNote: text("review_note"),
    sourcePage: integer("source_page"),
    explanation: text("explanation"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("items_part_number").on(t.partId, t.number)],
);

/** Rendered source pages and other files belonging to a test. */
export const assets = pgTable("assets", {
  id: serial("id").primaryKey(),
  testId: integer("test_id").notNull().references(() => tests.id, { onDelete: "cascade" }),
  kind: text("kind").$type<"page" | "audio">().notNull(),
  /** Path relative to ASSETS_DIR. */
  path: text("path").notNull(),
  page: integer("page"),
  width: integer("width"),
  height: integer("height"),
});
