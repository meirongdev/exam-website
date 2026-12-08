import fs from "node:fs";
import path from "node:path";
import { sha256Hex } from "@/content/audio";
import { layout } from "./layout";

/**
 * Where every test stands: which have a listening paper, and for each how far the audio has got.
 * Read-only, from the files under materials/ (it does not ask the store). Cheap enough to run at any time.
 */

export type StatusRow = {
  slug: string;
  title: string;
  /** Listening Part numbers the test has. */
  parts: number[];
  /** `ok`: there, as the manifest says; `changed`: there, but not the file the manifest recorded; `missing`. */
  keyPdf: "ok" | "changed" | "missing";
  /** What the test's manifest says the key file is, to tell the user which file to bring; null when the manifest knows of none. */
  keyPdfExpected: { originalName: string; sha256: string } | null;
  /** Where the manifest says the test's files came from (a folder on another machine, a shared drive). */
  origin: string | null;
  /** The manifest lists a transcript as missing and no key file at all: there is nothing to extract the text from. */
  noTranscriptSource: boolean;
  script: boolean;
  check: "none" | "ok" | "errors";
  planned: number;
  built: number;
  qa: "none" | "ok" | "red";
  /** Id of the set last archived, from the receipt. */
  archived: string | null;
};

function json(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

type Loose = Record<string, unknown>;

/** Every test directory under `root` that has a listening paper. */
export function readStatus(root: string): StatusRow[] {
  const rows: StatusRow[] = [];
  for (const name of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
    const dir = path.join(root, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const doc = json(path.join(dir, "test.json")) as Loose | null;
    const paper = (doc?.papers as Loose[] | undefined)?.find((p) => p.kind === "listening");
    if (!doc || !paper) continue;
    const L = layout(name, root);
    const parts = ((paper.parts as Loose[]) ?? []).map((p) => Number(p.number)).sort((a, b) => a - b);

    const expected = ((json(path.join(dir, "manifest.json")) as Loose | null)?.files as Record<string, Loose> | undefined)?.["source/key.pdf"];
    const keyPdfExpected = expected ? { originalName: String(expected.originalName ?? "Key.pdf"), sha256: String(expected.sha256 ?? "") } : null;
    const manifestJson = json(path.join(dir, "manifest.json")) as Loose | null;
    const origin = typeof manifestJson?.origin === "string" ? manifestJson.origin : null;
    const noTranscriptSource = !keyPdfExpected && ((manifestJson?.missing as unknown[]) ?? []).some((m) => /transcript/i.test(String(m)));
    let keyPdf: StatusRow["keyPdf"] = "missing";
    if (fs.existsSync(L.keyPdf)) keyPdf = !keyPdfExpected?.sha256 || sha256Hex(fs.readFileSync(L.keyPdf)) === keyPdfExpected.sha256 ? "ok" : "changed";

    const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
    const check = read(L.check);
    const qa = read(L.qa);
    const manifest = json(L.manifest) as Loose | null;
    const receipt = json(L.archiveReceipt) as Loose | null;
    rows.push({
      slug: name,
      title: String(doc.title ?? name),
      parts,
      keyPdf,
      keyPdfExpected,
      origin,
      noTranscriptSource,
      script: fs.existsSync(L.script),
      check: check === null ? "none" : /No disagreement/.test(check) ? "ok" : "errors",
      planned: parts.filter((n) => fs.existsSync(L.plan(n))).length,
      built: ((manifest?.parts as unknown[]) ?? []).length,
      qa: qa === null ? "none" : /✓ no red/.test(qa) ? "ok" : "red",
      archived: typeof receipt?.id === "string" ? receipt.id : null,
    });
  }
  return rows;
}

const cell = (s: string, w: number) => s.padEnd(w);

export function renderStatus(rows: StatusRow[]): string {
  if (rows.length === 0) return "No test with a listening paper under materials/.";
  const w = Math.max(...rows.map((r) => r.slug.length), 4);
  const lines = [[cell("test", w), "key.pdf", "script", "check ", "planned", "audio  ", "qa  ", "archived"].join("  ")];
  for (const r of rows) {
    const n = r.parts.length;
    lines.push([cell(r.slug, w), cell(r.keyPdf, 7), cell(r.script ? "yes" : "-", 6), cell(r.check === "none" ? "-" : r.check, 6), cell(`${r.planned}/${n}`, 7), cell(`${r.built}/${n}`, 7), cell(r.qa === "none" ? "-" : r.qa, 4), r.archived ?? "-"].join("  "));
  }
  const missing = rows.filter((r) => r.keyPdf === "missing" && !r.noTranscriptSource);
  const done = rows.filter((r) => r.parts.length > 0 && r.built >= r.parts.length).length;
  lines.push("", `${rows.length} test(s) with a listening paper; audio is complete for ${done}.`);
  if (missing.length) {
    lines.push("", `Needs the printed answer key (with the listening transcript) at materials/<slug>/source/key.pdf for ${missing.length}:`);
    for (const r of missing) {
      const file = r.keyPdfExpected ? `${r.keyPdfExpected.originalName}${r.keyPdfExpected.sha256 ? `, sha256 ${r.keyPdfExpected.sha256.slice(0, 12)}…` : ""}` : "key.pdf";
      lines.push(`  ${r.slug}  (${file}${r.origin ? `; from ${r.origin}` : ""})`);
    }
  }
  const nothing = rows.filter((r) => r.keyPdf === "missing" && r.noTranscriptSource);
  if (nothing.length) lines.push("", `No transcript exists for ${nothing.map((r) => r.slug).join(", ")}: the manifest lists no answer key (the transcript has to come from somewhere else first).`);
  const changed = rows.filter((r) => r.keyPdf === "changed");
  if (changed.length) lines.push("", `key.pdf is not the file the manifest recorded for: ${changed.map((r) => r.slug).join(", ")} (a re-scan? check it is the right test).`);
  return lines.join("\n");
}

/**
 * Why `--all` leaves a test out of a command, or null when it should run. Only about files that must
 * exist before the command can start; anything else is the command's own failure to report.
 */
export function skipReason(command: string, row: StatusRow, force: boolean): string | null {
  if (command === "extract") {
    if (row.keyPdf === "missing") return "no source/key.pdf";
    if (row.script && !force) return "script.json exists (it may have been corrected by hand; --force reads it again)";
    return null;
  }
  return row.script ? null : "no script.json yet (extract it first)";
}
