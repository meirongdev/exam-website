/**
 * Copy answers that came from a printed answer key into a test that is already in the database,
 * then optionally publish the papers that have nothing left to fix.
 *
 *   pnpm apply-key --document materials/<slug>/test.json --key materials/<slug>/source/key.pdf   # fills test.json
 *   pnpm sync-keys [--write] [--publish] [slug …]                                               # test.json → database
 *
 * Re-importing a test is refused (it would discard review work), so this is how a key reaches a test
 * that was imported earlier. Without --write nothing changes: it only reports what it would do.
 * Only items whose answer is still an unconfirmed AI suggestion are touched, so anything an admin
 * already reviewed is left alone. --publish goes through publishBlockers(), the same check as the
 * admin "publish" button: papers with flagged items, missing answers or no audio stay drafts.
 *
 * Local dev uses PGlite: stop `pnpm dev` first (single-process database).
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { getDb } from "@/db";
import { publishBlockers } from "@/content/checks";
import { listTests, loadTest, setPaperStatus, updateItem } from "@/content/repository";
import { TestDocument } from "@/schema/content";

const { values: args, positionals } = parseArgs({
  options: { write: { type: "boolean", default: false }, publish: { type: "boolean", default: false } },
  allowPositionals: true,
});
if (args.publish && !args.write) {
  console.error("✗ --publish needs --write");
  process.exit(1);
}

/**
 * JSON with sorted keys and without crop paths. The database stores prompts as jsonb, which does
 * not keep key order, and crop `asset` paths are only filled in at import time.
 */
function canon(value: unknown): string {
  const normalise = (x: unknown): unknown =>
    Array.isArray(x)
      ? x.map(normalise)
      : x && typeof x === "object"
        ? Object.fromEntries(
            Object.entries(x as Record<string, unknown>)
              .filter(([k, v]) => v !== undefined && k !== "asset")
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, normalise(v)]),
          )
        : x;
  return JSON.stringify(normalise(value));
}

const db = await getDb();
const all = await listTests(db);
const slugs = positionals.length ? positionals : all.map((t) => t.slug);

let totalUpdated = 0;
let totalPublished = 0;
for (const slug of slugs) {
  const row = all.find((t) => t.slug === slug);
  const file = path.join("materials", slug, "test.json");
  if (!row || !fs.existsSync(file)) {
    console.log(`${slug}: skipped (${row ? "no test.json" : "not in the database"})`);
    continue;
  }
  const parsed = TestDocument.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) {
    console.log(`${slug}: skipped (test.json does not match the schema)`);
    continue;
  }
  const doc = parsed.data;
  const test = (await loadTest(db, row.id))!;

  let updated = 0;
  let alreadyDone = 0;
  let reviewedByAdmin = 0;
  let differs = 0;
  for (const paper of test.papers) {
    const docPaper = doc.papers.find((p) => p.kind === paper.kind);
    for (const part of paper.parts) {
      const docPart = docPaper?.parts.find((p) => p.number === part.number);
      for (const dbItem of part.items) {
        const docItem = docPart?.items.find((i) => i.number === dbItem.number);
        if (!docItem || docItem.prompt.type !== dbItem.prompt.type || canon(docItem.prompt) !== canon(dbItem.prompt)) {
          differs++; // the question was edited after import: do not guess which side is right
          continue;
        }
        if (docItem.answerSource !== "answer_key") continue; // the key was not applied to this one
        if (dbItem.answerSource === "answer_key") {
          alreadyDone++;
          continue;
        }
        if (dbItem.answerSource !== "ai_suggested" && dbItem.answerSource !== null) {
          reviewedByAdmin++;
          continue;
        }
        if (args.write) {
          await updateItem(db, dbItem.id, {
            answer: docItem.answer,
            answerSource: "answer_key",
            needsReview: docItem.needsReview,
            reviewNote: docItem.reviewNote,
          });
        }
        updated++;
      }
    }
  }
  totalUpdated += updated;

  const lines: string[] = [];
  if (args.write) {
    for (const paper of (await loadTest(db, row.id))!.papers) {
      const blockers = publishBlockers(paper);
      if (blockers.length === 0 && paper.status === "draft" && args.publish) {
        await setPaperStatus(db, paper.id, "published");
        totalPublished++;
        lines.push(`${paper.kind}: published`);
      } else if (blockers.length === 0) {
        lines.push(`${paper.kind}: ready (${paper.status})`);
      } else {
        const flagged = blockers.filter((b) => b.message === "flagged for review").map((b) => `q${b.item}`);
        const other = blockers.find((b) => b.message !== "flagged for review");
        lines.push(
          `${paper.kind}: ${blockers.length} blockers` +
            (flagged.length ? ` (flagged: ${flagged.join(",")})` : "") +
            (other ? ` (e.g. ${other.message})` : ""),
        );
      }
    }
  }
  console.log(
    `${slug}: ${args.write ? "updated" : "would update"} ${updated} answers` +
      (alreadyDone ? `, ${alreadyDone} already from key` : "") +
      (reviewedByAdmin ? `, ${reviewedByAdmin} left alone (admin-reviewed)` : "") +
      (differs ? `, ${differs} items differ from test.json (not touched)` : "") +
      (lines.length ? `\n    ${lines.join("\n    ")}` : ""),
  );
}
console.log(`\n${args.write ? "updated" : "would update"} ${totalUpdated} answers in total${args.publish ? `, published ${totalPublished} papers` : ""}`);
process.exit(0);
