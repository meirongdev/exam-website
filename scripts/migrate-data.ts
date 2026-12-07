/**
 * Moves the exam content from the local snapshot into homelab: the database rows (tests, papers,
 * parts, items, assets) into DATABASE_URL and the files under .data/assets into the S3 bucket.
 * Student data is never moved (the tool refuses a source that has any).
 *
 * It is a one-off, run from a workstation through `kubectl port-forward` to the cluster's apps-pg
 * and Garage, after `pnpm db:migrate` has created the schema. Secrets come from the environment,
 * never from arguments. See deploy/README.md §5 for the whole procedure.
 *
 *   DATABASE_URL=... S3_ENDPOINT=http://127.0.0.1:3900 S3_BUCKET=exam-assets \
 *   S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... pnpm migrate-data              # dry run: reads, writes nothing
 *   ... pnpm migrate-data --apply                                                # assets first, then the database
 *   ... pnpm migrate-data --verify-only                                          # compare, write nothing
 *
 *   --only assets|db     do one side only
 *   --source-db <dir>    PGlite snapshot (default .data/pglite; a copy is opened, the original is untouched)
 *   --source-assets <dir>   (default .data/assets)
 *
 * Assets go first so that no published paper is visible before its images are.
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import type { Db } from "@/db";
import { schema } from "@/db";
import {
  contentCounts,
  copyContent,
  isHomelabHost,
  listLocalFiles,
  missingReferenced,
  openSnapshot,
  referencedAssetKeys,
  sourceProblems,
  targetProblems,
  uploadAssets,
  verifyAssets,
  verifyContent,
} from "@/ops/content-migration";
import { createS3Client, createS3Store, s3ConfigFromEnv } from "@/storage/s3-store";

const { values: args } = parseArgs({
  options: {
    apply: { type: "boolean", default: false },
    "verify-only": { type: "boolean", default: false },
    only: { type: "string" },
    "source-db": { type: "string", default: ".data/pglite" },
    "source-assets": { type: "string", default: ".data/assets" },
  },
});

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

if (args.only && args.only !== "assets" && args.only !== "db") fail("--only takes assets or db");
if (args.apply && args["verify-only"]) fail("--apply and --verify-only cannot be combined");
const doAssets = args.only !== "db";
const doDb = args.only !== "assets";
const mode = args.apply ? "APPLY" : args["verify-only"] ? "VERIFY ONLY" : "DRY RUN";
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const problems: string[] = [];

console.log(`migrate-data: ${mode}`);

// --- source (read only) -----------------------------------------------------
const assetsRoot = path.resolve(args["source-assets"]);
const files = listLocalFiles(assetsRoot);
console.log(`source assets   ${assetsRoot}: ${files.length} files, ${mb(files.reduce((n, f) => n + f.size, 0))}`);

const snapshot = await openSnapshot(path.resolve(args["source-db"]));
const source = snapshot.db;
console.log(`source database ${path.resolve(args["source-db"])} (opened as a temporary copy)`);
const sourceCounts = await contentCounts(source);
console.log(`  rows: ${Object.entries(sourceCounts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
problems.push(...(await sourceProblems(source)));
const missing = missingReferenced(await referencedAssetKeys(source), files);
if (missing.length > 0) problems.push(`${missing.length} files the content refers to are not in ${assetsRoot} (first: ${missing[0]})`);

// --- targets ----------------------------------------------------------------
let target: Db | undefined;
let pool: Pool | undefined;
const dry = mode === "DRY RUN";
if (doDb && !process.env.DATABASE_URL && dry) console.log("target database not configured (DATABASE_URL unset): the source report above is all a dry run can show");
else if (doDb) {
  const url = process.env.DATABASE_URL;
  if (!url) fail("DATABASE_URL is not set (it points at apps-pg through a port-forward)");
  const u = new URL(url);
  if (!isHomelabHost(u.hostname)) fail(`DATABASE_URL host ${u.hostname} is not loopback or an in-cluster name: the exam material only goes to homelab services`);
  pool = new Pool({ connectionString: url, max: 2 });
  pool.on("error", (err) => console.error("postgres pool error", err));
  target = drizzle(pool, { schema }) as unknown as Db;
  const who = ((await target.execute(sql`select current_database() as db, current_user as usr, current_setting('role') as role`)) as unknown as { rows: Record<string, string>[] }).rows[0];
  console.log(`target database ${u.hostname}:${u.port || 5432}/${who.db} as ${who.usr} (role ${who.role})`);
  if (!args["verify-only"]) problems.push(...(await targetProblems(target)));
}

let store: ReturnType<typeof createS3Store> | undefined;
const s3cfg = s3ConfigFromEnv();
if (doAssets && !s3cfg && dry) console.log("target assets not configured (S3_BUCKET unset): not checked");
else if (doAssets) {
  const cfg = s3cfg;
  if (!cfg) fail("S3_BUCKET is not set (this tool never falls back to local disk)");
  const host = new URL(cfg.endpoint).hostname;
  if (!isHomelabHost(host)) fail(`S3_ENDPOINT host ${host} is not loopback or an in-cluster name: the exam material only goes to homelab services`);
  store = createS3Store(createS3Client(cfg), cfg.bucket);
  console.log(`target assets   ${cfg.endpoint} bucket ${cfg.bucket}`);
}

if (problems.length > 0) {
  console.error("\nnot going further:");
  for (const p of problems) console.error(`  ✗ ${p}`);
  await snapshot.close();
  await pool?.end();
  process.exit(1);
}

let ok = true;
const report = (good: boolean, text: string) => {
  ok &&= good;
  console.log(`${good ? "✓" : "✗"} ${text}`);
};

try {
  if (dry) {
    console.log(`\nwould upload ${files.length} files, then copy ${Object.values(sourceCounts).reduce((a, b) => a + b, 0)} rows. Nothing was written; pass --apply.`);
  }

  if (doAssets && store) {
    if (args.apply) {
      console.log(`\nuploading ${files.length} files…`);
      let last = 0;
      await uploadAssets(assetsRoot, store, files, {
        onProgress: (n) => {
          if (n - last >= 100 || n === files.length) {
            console.log(`  ${n}/${files.length}`);
            last = n;
          }
        },
      });
    }
    if (args.apply || args["verify-only"]) {
      console.log("reading every file back…");
      const check = await verifyAssets(assetsRoot, store, files);
      report(check.missing.length === 0 && check.mismatched.length === 0, `assets: ${check.checked} read back, ${check.missing.length} missing, ${check.mismatched.length} different`);
      for (const k of [...check.missing, ...check.mismatched].slice(0, 10)) console.log(`    ${k}`);
    }
  }

  if (doDb && target) {
    if (args.apply) {
      console.log("\ncopying rows in one transaction…");
      const copied = await copyContent(source, target);
      console.log(`  copied: ${Object.entries(copied).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    }
    if (args.apply || args["verify-only"]) {
      for (const c of await verifyContent(source, target)) report(c.ok, `${c.table.padEnd(7)} source ${c.source}, target ${c.target}${c.ok ? ", digests equal" : ", DIFFERENT"}`);
    }
  }
} finally {
  await snapshot.close();
  await pool?.end();
}

if (!dry) console.log(ok ? "\nDONE: everything verified" : "\nFAILED: see ✗ above");
process.exit(ok ? 0 : 1);
