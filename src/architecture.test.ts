import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Architectural boundary guards checked statically on every test run:
 *
 * 1. Client components (`"use client"`) never import database, auth, storage,
 *    or server-only business modules — even for types (shared types live in
 *    `types.ts` / `view.ts` / `schema/`).
 * 2. Student routes and components never import admin-only modules (results
 *    with answer keys, writing marking, or AI pre-marking tables/drafts).
 */

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SRC = join(ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const isSource = (p: string) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p);
const posixRel = (p: string) => relative(ROOT, p).split(sep).join("/");

function importsOf(code: string): string[] {
  return [...code.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
}

const SERVER_ONLY_MODULES = [
  /^@\/db(\/|$)/,
  /^@\/auth\//,
  /^@\/storage\//,
  /^@\/lib\/(action|logger|metrics|request-id)$/,
  /^@\/content\/(repository|study)$/,
  /^@\/attempts\/(service|listing|session|results|helpers|admin-results|grade-writing|students|paper-cache|dictation)$/,
  /^@\/ai-marking\/(queue|worker|runtime|request|config)$/,
];

const ADMIN_ONLY_MODULES = [
  /^@\/attempts\/admin-results$/,
  /^@\/attempts\/grade-writing$/,
  /^@\/app\/admin\//,
  /^@\/features\/admin\//,
  /^@\/ai-marking\/(queue|worker|request|view)$/,
];

describe("architecture boundaries", () => {
  const files = walk(SRC).filter(isSource);

  it("client components never import database, auth, storage, or server business modules", () => {
    const violations: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      if (!/^\s*["']use client["'];?/.test(code)) continue;
      for (const spec of importsOf(code)) {
        if (SERVER_ONLY_MODULES.some((re) => re.test(spec))) {
          violations.push(`${posixRel(file)} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("student pages and features never import admin-only results, grading, or AI draft data", () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = posixRel(file);
      if (!rel.startsWith("src/app/(student)/") && !rel.startsWith("src/features/student/")) continue;
      const code = readFileSync(file, "utf8");
      for (const spec of importsOf(code)) {
        // Submitting an attempt may wake the AI worker (`kickAiMarking`), never read drafts.
        if (rel === "src/features/student/actions.ts" && spec === "@/ai-marking/runtime") continue;
        if (ADMIN_ONLY_MODULES.some((re) => re.test(spec))) {
          violations.push(`${rel} -> ${spec}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
