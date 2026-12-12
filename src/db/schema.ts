import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, serial, smallint, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type {
  AnswerKey,
  AnswerSource,
  ItemPrompt,
  ItemType,
  PaperKind,
  Stimulus,
} from "@/schema/content";
import type { StudyBlock, StudyCollection, VocabEntry } from "@/schema/study";

export const tests = pgTable("tests", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  sourceFile: text("source_file").notNull(),
  pageCount: integer("page_count").notNull(),
  /** Optional study collection id (e.g. "ket-listening-book") for dedicated practice shelves. */
  studyCollection: text("study_collection").$type<StudyCollection | null>(),
  /** Display order within `studyCollection` (1..N). */
  studyOrder: integer("study_order"),
  /** Short chapter/unit label within `studyCollection`, e.g. "Part 1 · Test 1". */
  studyLabel: text("study_label"),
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
    /** How many times a student may play this part's audio in exam mode (practice mode: unlimited). */
    audioPlays: smallint("audio_plays").notNull().default(1),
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
export const assets = pgTable(
  "assets",
  {
    id: serial("id").primaryKey(),
    testId: integer("test_id").notNull().references(() => tests.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"page" | "audio">().notNull(),
    /** Path relative to ASSETS_DIR. */
    path: text("path").notNull(),
    page: integer("page"),
    width: integer("width"),
    height: integer("height"),
  },
  (t) => [index("assets_test_kind").on(t.testId, t.kind)],
);

// ---------------------------------------------------------------------------
// Students and attempts (M2)
// ---------------------------------------------------------------------------

/** Student accounts, created by the admin. Only what is needed to log in. */
export const students = pgTable("students", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  /** scrypt: "salt:hash", both base64. */
  passwordHash: text("password_hash").notNull(),
  disabled: boolean("disabled").notNull().default(false),
  /** Consecutive wrong passwords since the last success or lock. */
  failedLogins: integer("failed_logins").notNull().default(0),
  /** While in the future, logins are refused even with the right password. */
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const attempts = pgTable(
  "attempts",
  {
    id: serial("id").primaryKey(),
    studentId: integer("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
    paperId: integer("paper_id").notNull().references(() => papers.id, { onDelete: "cascade" }),
    mode: text("mode").$type<"exam" | "practice">().notNull(),
    /** Items in this attempt, in order (whole paper, chosen parts, or wrong items of an earlier attempt). */
    itemIds: jsonb("item_ids").$type<number[]>().notNull(),
    /** The attempt this one redoes, if any. */
    retryOf: integer("retry_of"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    /** Exam mode only: answers after this moment are not accepted. */
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    score: integer("score"),
    maxScore: integer("max_score"),
  },
  (t) => [
    // At most one unsubmitted exam per student and paper, so a second tab cannot restart the clock.
    uniqueIndex("attempts_one_open_exam").on(t.studentId, t.paperId).where(sql`${t.mode} = 'exam' and ${t.submittedAt} is null`),
    index("attempts_student_paper").on(t.studentId, t.paperId, t.startedAt),
    index("attempts_paper_id").on(t.paperId),
  ],
);

export const responses = pgTable(
  "responses",
  {
    attemptId: integer("attempt_id").notNull().references(() => attempts.id, { onDelete: "cascade" }),
    itemId: integer("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
    value: text("value"),
    flagged: boolean("flagged").notNull().default(false),
    /** Practice mode: the student checked this item; it is now graded and locked. */
    checked: boolean("checked").notNull().default(false),
    status: text("status").$type<"correct" | "incorrect" | "unanswered" | "manual">(),
    score: integer("score"),
    /**
     * Snapshot taken when the item is graded (practice check or submit), so results keep
     * showing the key they were graded against even if the admin later edits the item.
     */
    maxScore: integer("max_score"),
    correctAnswer: text("correct_answer"),
    explanation: text("explanation"),
    /** Writing items: the admin's comment, and when the item was marked (also set for a blank answer, scored 0 on submit). */
    feedback: text("feedback"),
    gradedAt: timestamp("graded_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.attemptId, t.itemId] }),
    index("responses_manual_ungraded").on(t.attemptId).where(sql`${t.status} = 'manual' and ${t.gradedAt} is null`),
  ],
);

export type AiDraftStatus = "pending" | "running" | "done" | "failed";

/**
 * The AI's draft mark for one writing answer, and the queue that produces it
 * (docs/writing-grading-plan.md §8.3). Admin-only: a student route never reads this table, and a
 * draft never becomes a mark by itself; the teacher's saved mark lives on `responses`.
 */
export const writingAiDrafts = pgTable(
  "writing_ai_drafts",
  {
    attemptId: integer("attempt_id").notNull(),
    itemId: integer("item_id").notNull(),
    status: text("status").$type<AiDraftStatus>().notNull().default("pending"),
    /** Model calls started for this draft so far. */
    tries: integer("tries").notNull().default(0),
    score: integer("score"),
    /** What the score is out of when the draft was made. */
    maxScore: integer("max_score"),
    feedback: text("feedback"),
    /**
     * The model's working: content points it found covered, the language errors it picked out, and
     * (since mark-writing-v2) its 0–5 mark on each A2 Key scale; content is null when it was not scored.
     */
    details: jsonb("details").$type<{
      coveredPoints: string[];
      errors: { text: string; fix: string }[];
      criteria?: { content: number | null; organisation: number; language: number };
    }>(),
    model: text("model"),
    promptVersion: text("prompt_version"),
    /** Why the last try failed. Never holds the student's text. */
    error: text("error"),
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.attemptId, t.itemId] }),
    foreignKey({ name: "writing_ai_drafts_response_fk", columns: [t.attemptId, t.itemId], foreignColumns: [responses.attemptId, responses.itemId] }).onDelete("cascade"),
    index("writing_ai_drafts_queue").on(t.status, t.queuedAt),
  ],
);

// ---------------------------------------------------------------------------
// Listening intensive dictation & study materials (Section 2 & 3)
// ---------------------------------------------------------------------------

/**
 * Transcript with marked dictation blanks and important vocabulary table for one listening Part.
 * Kept separate from `parts` so exam hot paths and StudentPaper caches never read answer-bearing
 * transcripts.
 */
export const partStudyMaterials = pgTable("part_study_materials", {
  partId: integer("part_id").primaryKey().references(() => parts.id, { onDelete: "cascade" }),
  scriptBlocks: jsonb("script_blocks").$type<StudyBlock[]>().notNull(),
  vocabulary: jsonb("vocabulary").$type<VocabEntry[]>().notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Student intensive dictation practice records, per Part. Isolated from `attempts`/`responses` so
 * 25-point KET Listening exam scores and teacher gradebooks stay clean.
 */
export const dictationAttempts = pgTable(
  "dictation_attempts",
  {
    id: serial("id").primaryKey(),
    studentId: integer("student_id").notNull().references(() => students.id, { onDelete: "cascade" }),
    partId: integer("part_id").notNull().references(() => parts.id, { onDelete: "cascade" }),
    values: jsonb("values").$type<Record<string, string>>().notNull().default({}),
    score: integer("score"),
    maxScore: integer("max_score"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("dictation_attempts_student_part").on(t.studentId, t.partId, t.startedAt)],
);
