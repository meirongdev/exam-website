/**
 * Import a scanned test PDF.
 *
 *   pnpm ingest --pdf materials/ket-test-1/source/test.pdf --slug ket-test-1 --title "KET Test 1"
 *       Renders pages, asks the configured model (LLM_BASE_URL / LLM_MODEL / LLM_API_KEY,
 *       any OpenAI-compatible endpoint) to extract every part and suggest reading
 *       answers, saves the draft to materials/<slug>/test.json, then loads it.
 *
 *   pnpm ingest --pdf materials/ket-test-1/source/test.pdf --document materials/ket-test-1/test.json
 *       Loads an existing (possibly hand-edited) draft without calling the model.
 *
 * Local dev uses PGlite: stop `pnpm dev` first (single-process database).
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { getDb } from "@/db";
import { checkPaper } from "@/content/checks";
import { documentCrops, renderCrop } from "@/content/crops";
import { insertTestDocument, TestExistsError, testSlugExists, type PageAsset } from "@/content/repository";
import { extractTest } from "@/ingest/extract";
import { createLlmClientFromEnv } from "@/llm/client";
import { renderPdf } from "@/ingest/render";
import { TestDocument } from "@/schema/content";
import { removeAssetDir, writeAsset } from "@/storage/assets";

const { values: args } = parseArgs({
  options: {
    pdf: { type: "string" },
    slug: { type: "string" },
    title: { type: "string" },
    document: { type: "string" },
    "no-suggest": { type: "boolean", default: false },
    dpi: { type: "string", default: "150" },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!args.pdf) fail("--pdf is required");
const pdfPath = path.resolve(args.pdf);
if (!fs.existsSync(pdfPath)) fail(`PDF not found: ${pdfPath}`);

console.log(`rendering ${path.basename(pdfPath)}…`);
const pages = renderPdf(fs.readFileSync(pdfPath), Number(args.dpi));
console.log(`  ${pages.length} pages`);

let raw: unknown;
if (args.document) {
  raw = JSON.parse(fs.readFileSync(args.document, "utf8"));
} else {
  if (!args.slug || !args.title) fail("--slug and --title are required when extracting with the model");
  const client = createLlmClientFromEnv();
  console.log(`  model: ${client.description}`);
  raw = await extractTest(client, pages, {
    slug: args.slug,
    title: args.title,
    sourceFile: path.relative(process.cwd(), pdfPath),
    suggest: !args["no-suggest"],
    log: (m) => console.log(`  ${m}`),
  });
  const out = path.join("materials", args.slug, "test.json");
  if (fs.existsSync(out)) fail(`${out} already exists; pass --document to load it, or move it away first`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(raw, null, 2) + "\n");
  console.log(`draft saved to ${out}`);
}

const parsed = TestDocument.safeParse(raw);
if (!parsed.success) {
  console.error(parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  fail("document does not match the content schema (fix the JSON and re-run with --document)");
}
const doc = parsed.data;
if (doc.source.pageCount !== pages.length) {
  fail(`document expects ${doc.source.pageCount} pages but the PDF has ${pages.length}`);
}

const issues = doc.papers.flatMap(checkPaper);
for (const i of issues) {
  console.log(`  ${i.severity === "error" ? "✗" : "!"} ${i.paper} part ${i.part ?? "-"}${i.item ? ` q${i.item}` : ""}: ${i.message}`);
}
if (issues.some((i) => i.severity === "error")) {
  console.log("  (errors are saved as-is; fix them in the review editor before publishing)");
}

const db = await getDb();
if (await testSlugExists(db, doc.slug)) {
  fail(`test "${doc.slug}" already exists. Delete it first if you really want to re-import (review work would be lost).`);
}
const base = `tests/${doc.slug}`;
await removeAssetDir(base);
const pageAssets: PageAsset[] = [];
for (const p of pages) {
  const rel = await writeAsset(`${base}/pages/p${p.page}.png`, p.png);
  pageAssets.push({ page: p.page, path: rel, width: p.width, height: p.height });
}
const crops = documentCrops(doc);
for (const c of crops) await renderCrop(doc.slug, pageAssets, c);
console.log(`  saved ${pageAssets.length} pages and ${crops.length} picture crops`);

try {
  const id = await insertTestDocument(db, doc, pageAssets);
  const counts = doc.papers.map((p) => `${p.kind}: ${p.parts.reduce((n, pt) => n + pt.items.length, 0)} items`).join(", ");
  console.log(`✓ imported "${doc.title}" as test ${id} (${counts})`);
  console.log(`  review it at /admin/tests/${id}`);
} catch (e) {
  if (e instanceof TestExistsError) fail(`${e.message}. Delete it first if you really want to re-import (review work would be lost).`);
  throw e;
}
process.exit(0);
