/**
 * Fill a draft test.json from the test's printed answer key.
 *
 *   pnpm apply-key --document materials/<slug>/test.json --key materials/<slug>/source/key.pdf [--test-number 1]
 *       Reads the key PDF with the configured model (LLM_BASE_URL / LLM_MODEL / LLM_API_KEY), saves the transcription to materials/<slug>/key.json,
 *       then applies it.
 *
 *   pnpm apply-key --document materials/<slug>/test.json --sheet materials/<slug>/key.json
 *       Applies an existing (possibly hand-checked) key.json without calling the model.
 *
 * Run it before `pnpm ingest --document …`. Nothing is written if any key
 * answer is rejected; fix key.json and re-run with --sheet. --dry-run prints
 * the changes only.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { extractKeySheet } from "@/ingest/extract";
import { applyKey, KeySheet } from "@/ingest/key";
import { createLlmClientFromEnv } from "@/llm/client";
import { renderPdf } from "@/ingest/render";
import type { AnswerKey } from "@/schema/content";

const { values: args } = parseArgs({
  options: {
    document: { type: "string" },
    key: { type: "string" },
    sheet: { type: "string" },
    "test-number": { type: "string" },
    "dry-run": { type: "boolean", default: false },
    dpi: { type: "string", default: "150" },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!args.document) fail("--document is required");
if (!!args.key === !!args.sheet) fail("pass exactly one of --key (PDF, read with the model) or --sheet (key.json)");
const docPath = path.resolve(args.document);
if (!fs.existsSync(docPath)) fail(`document not found: ${docPath}`);

let sheet: KeySheet;
if (args.sheet) {
  const parsed = KeySheet.safeParse(JSON.parse(fs.readFileSync(args.sheet, "utf8")));
  if (!parsed.success) fail(`key sheet is invalid:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  sheet = parsed.data;
} else {
  const out = path.join(path.dirname(docPath), "key.json");
  if (fs.existsSync(out)) fail(`${out} already exists; pass --sheet to use it, or move it away first`);
  console.log(`rendering ${path.basename(args.key!)}…`);
  const pages = renderPdf(fs.readFileSync(args.key!), Number(args.dpi));
  const client = createLlmClientFromEnv();
  console.log(`  ${pages.length} pages; reading the key with ${client.description}…`);
  const started = Date.now();
  sheet = await extractKeySheet(client, pages);
  console.log(`  done in ${((Date.now() - started) / 1000).toFixed(0)} s`);
  fs.writeFileSync(out, JSON.stringify(sheet, null, 2) + "\n");
  console.log(`key saved to ${out}`);
}

if (args["test-number"] && sheet.testNumber !== Number(args["test-number"])) {
  fail(`key is for test ${sheet.testNumber ?? "?"}, expected ${args["test-number"]}`);
}

const fmt = (a: AnswerKey | null) =>
  !a ? "—" : a.kind === "choice" ? a.correct : a.kind === "text" ? `${a.accepted.join(" / ")} (${a.format})` : "model answer";

const { doc, changes, issues } = applyKey(JSON.parse(fs.readFileSync(docPath, "utf8")), sheet);
for (const c of changes) {
  const was = c.before ? ` (was ${fmt(c.before)}, ${c.beforeSource})` : "";
  console.log(`  ${c.conflict ? "!" : "·"} ${c.paper} q${c.item}: ${fmt(c.after)}${was}${c.conflict ? "  ← disagrees, flagged for review" : ""}`);
}
for (const i of issues) console.log(`  ${i.severity === "error" ? "✗" : "!"} ${i.paper}${i.item ? ` q${i.item}` : ""}: ${i.message}`);
const conflicts = changes.filter((c) => c.conflict).length;
console.log(`${changes.length} answers from the key, ${conflicts} disagree with AI suggestions, ${issues.length} issues`);

if (issues.some((i) => i.severity === "error")) fail("key answers were rejected; nothing written");
if (args["dry-run"]) {
  console.log("dry run: nothing written");
} else {
  fs.writeFileSync(docPath, JSON.stringify(doc, null, 2) + "\n");
  console.log(`✓ updated ${path.relative(process.cwd(), docPath)}`);
}
