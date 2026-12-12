/**
 * Links listening study materials (Section 2 dictation blanks + Section 3 full transcript &
 * vocabulary table) to a test's listening paper, and optionally tags its study collection.
 *
 *   pnpm attach-study --slug <slug> [--file materials/<slug>/study.json]            # dry run
 *   pnpm attach-study --slug <slug> [--file materials/<slug>/study.json] --apply    # write
 *
 * Safe on published papers (questions and audio links are untouched). Enforces the same homelab
 * target guardrail as `pnpm attach-audio`.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { applyStudyAttach, planStudyAttach } from "@/content/study";
import { getDb } from "@/db";
import { nonHomelabTarget } from "@/ops/content-migration";
import { StudyDocument } from "@/schema/study";

const { values: args } = parseArgs({
  options: {
    slug: { type: "string" },
    file: { type: "string" },
    apply: { type: "boolean", default: false },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!args.slug || !/^[a-z0-9-]+$/.test(args.slug)) fail("--slug <slug> is required (lower case letters, digits and hyphens)");
const slug = args.slug;
const filePath = path.resolve(args.file ?? path.join("materials", slug, "study.json"));
if (!fs.existsSync(filePath)) fail(`study file not found: ${filePath}`);

const refused = nonHomelabTarget();
if (refused) fail(refused);

const parsed = StudyDocument.safeParse(JSON.parse(fs.readFileSync(filePath, "utf8")));
if (!parsed.success) {
  console.error(parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  fail("study.json does not match StudyDocument schema");
}
if (parsed.data.slug !== slug) fail(`study.json slug is "${parsed.data.slug}", expected "${slug}"`);

const database = process.env.DATABASE_URL ? "DATABASE_URL" : "local PGlite";
console.log(`attach-study: ${args.apply ? "APPLY" : "DRY RUN"} · test ${slug} · ${path.relative(process.cwd(), filePath)}\n  database: ${database}`);

const db = await getDb();
const plan = await planStudyAttach(db, parsed.data);
for (const e of plan.entries) {
  console.log(`  Part ${e.partNumber}: ${e.blanks} blanks, ${e.vocab} vocab${e.replacing ? "  [update]" : "  [new]"}`);
}
if (plan.collection) console.log(`  collection: ${plan.collection} (order=${plan.order ?? "-"}, label=${plan.label ?? "-"})`);
if (plan.problems.length) {
  for (const p of plan.problems) console.error(`✗ ${p}`);
  process.exit(1);
}

if (!args.apply) {
  console.log("dry run: nothing written. Add --apply to write.");
  process.exit(0);
}

await applyStudyAttach(db, parsed.data);
console.log(`✓ attached study materials for ${plan.entries.length} Part(s) on "${plan.title}"`);
process.exit(0);
