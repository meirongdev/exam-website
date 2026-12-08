/**
 * Links finished listening audio to a test: puts the mp3 files in the asset store and points each
 * Part's `audio_asset` at its file. The site has no audio upload; this is the way in.
 *
 *   pnpm attach-audio --slug <slug> [--dir materials/<slug>/listening/audio] [--plays 1]            # dry run
 *   pnpm attach-audio --slug <slug> --apply [--delete-replaced]                                      # write
 *
 * Files are matched to Parts by name: `part-1.mp3` … `part-5.mp3`. Nothing is written if any file
 * has a problem, if the paper is published (unpublish it first), or if a target is not homelab.
 * `--plays` is how often a student may play a Part in exam mode: 1 for the synthesized audio (the
 * repeat is already inside the file), 2 for a recording that is played through once.
 *
 * Reads DATABASE_URL and S3_* from the environment like the site does (unset: local PGlite and
 * .data/assets, for development; stop `pnpm dev` first). Against the cluster, go through
 * `kubectl port-forward` as in deploy/README.md §5. Real material is only ever written to homelab
 * services, so a DATABASE_URL or S3_ENDPOINT whose host is not loopback or in-cluster is refused.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { applyAttach, planAttach, type AudioInput } from "@/content/attach-audio";
import { getDb } from "@/db";
import { nonHomelabTarget } from "@/ops/content-migration";

const { values: args } = parseArgs({
  options: {
    slug: { type: "string" },
    dir: { type: "string" },
    plays: { type: "string", default: "1" },
    apply: { type: "boolean", default: false },
    "delete-replaced": { type: "boolean", default: false },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (!args.slug || !/^[a-z0-9-]+$/.test(args.slug)) fail("--slug <slug> is required (lower case letters, digits and hyphens)");
if (args["delete-replaced"] && !args.apply) fail("--delete-replaced needs --apply");
const slug = args.slug;
const dir = path.resolve(args.dir ?? path.join("materials", slug, "listening", "audio"));
if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`${dir} is not a directory`);

const refused = nonHomelabTarget();
if (refused) fail(refused);

const files: AudioInput[] = fs
  .readdirSync(dir)
  .filter((n) => n.toLowerCase().endsWith(".mp3"))
  .sort()
  .map((name) => ({ name, bytes: fs.readFileSync(path.join(dir, name)) }));

const target = process.env.S3_BUCKET ? `S3 bucket ${process.env.S3_BUCKET} at ${process.env.S3_ENDPOINT}` : `local disk (${process.env.ASSETS_DIR ?? ".data/assets"})`;
const database = process.env.DATABASE_URL ? "DATABASE_URL" : "local PGlite";
console.log(`attach-audio: ${args.apply ? "APPLY" : "DRY RUN"} · test ${slug} · files from ${dir}\n  store: ${target}\n  database: ${database}`);

const db = await getDb();
const plan = await planAttach(db, slug, files, { plays: Number(args.plays) });
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(2)} MB`;
for (const e of plan.entries) {
  console.log(`  Part ${e.part}: ${e.file} (${mb(e.size)}) → ${e.key}${e.previous ? (e.previous === e.key ? "  [already linked]" : `  [replaces ${e.previous}]`) : ""}`);
}
if (plan.untouched.length) console.log(`  no file for Part ${plan.untouched.join(", ")}: left as they are`);
if (plan.problems.length) {
  for (const p of plan.problems) console.error(`✗ ${p}`);
  process.exit(1);
}
console.log(`  plays in exam mode: ${plan.plays}`);

if (!args.apply) {
  console.log("dry run: nothing written. Add --apply to write.");
  process.exit(0);
}

const result = await applyAttach(db, plan, files, { deleteReplaced: args["delete-replaced"] });
console.log(`✓ linked ${plan.entries.length} Part(s): ${result.uploaded.length} file(s) uploaded, ${result.unchanged.length} already in place`);
if (result.deleted.length) console.log(`  deleted replaced: ${result.deleted.join(", ")}`);
if (result.kept.length) console.log(`  replaced files kept in the store (a student may still have the old link open); delete with --delete-replaced once sure:\n    ${result.kept.join("\n    ")}`);
console.log("The paper is still a draft: listen to each Part in the admin review page, then publish.");
process.exit(0);
