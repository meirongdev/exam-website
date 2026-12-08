import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aiMarkingEnabled } from "@/ai-marking/config";
import { aiMarkingStatus } from "./ai-status";
import { AI_MARKING, BLOCKERS, FAQ, FLOW, GLOSSARY, PAGE_HELP, TASKS } from "./content";
import { HelpText, parseHelp } from "./HelpText";
import { Manual } from "./Manual";

/**
 * The manual must not drift from the pages it describes. These tests tie it to the source:
 * every admin page has an entry, every 「label」 is on screen somewhere, every setting name is
 * one the code reads. They fail when a button is renamed or a variable is dropped.
 */

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const isSource = (p: string) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p);
const inHelp = (p: string) => relative(ROOT, p).split(sep).join("/").match(/^src\/(features|app)\/admin\/help\//) != null;

/** What the admin and the student actually see: the pages and components, not the manual itself. */
function screenSource(): string {
  const dirs = ["src/app/admin", "src/features/admin", "src/features/results", "src/features/student", "src/app/(student)"];
  return dirs
    .flatMap((d) => walk(join(ROOT, d)))
    .filter((p) => isSource(p) && !inHelp(p))
    .map((p) => readFileSync(p, "utf8"))
    .join("\n");
}

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

const ALL_TEXT = strings([PAGE_HELP, FLOW, TASKS, BLOCKERS.map((b) => b.meaning), AI_MARKING, GLOSSARY, FAQ]);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("every admin page has help", () => {
  it("PAGE_HELP lists exactly the pages under src/app/admin (the login page needs none, the manual is itself help)", () => {
    const routes = walk(join(ROOT, "src/app/admin"))
      .filter((p) => p.endsWith(`${sep}page.tsx`))
      .map((p) => "/" + relative(join(ROOT, "src/app"), p).split(sep).slice(0, -1).join("/"))
      .filter((r) => r !== "/admin/login" && r !== "/admin/help")
      .sort();
    expect(Object.values(PAGE_HELP).map((h) => h.route).sort()).toEqual(routes);
  });

  it("each entry says what the page is for and gives steps", () => {
    for (const h of Object.values(PAGE_HELP)) {
      expect(h.name).not.toBe("");
      expect(h.does).not.toBe("");
      expect(h.steps.length).toBeGreaterThan(0);
      expect(h.notes.length).toBeGreaterThan(0);
    }
  });

  it("task ids are unique, they are the anchors", () => {
    const ids = TASKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("labels in the manual are on screen", () => {
  const labels = [...new Set(ALL_TEXT.flatMap((s) => [...s.matchAll(/「([^」]+)」/g)].map((m) => m[1])))];
  const screen = screenSource();

  it("uses some labels at all", () => {
    expect(labels.length).toBeGreaterThan(30);
  });

  it("every 「label」 appears in the admin or student source", () => {
    const missing = labels.filter((l) => !screen.includes(l));
    // A renamed button lands here: update content.ts to the new name (or the new page text).
    expect(missing).toEqual([]);
  });
});

describe("blocker messages", () => {
  it("each message the manual explains is still one checks.ts writes", () => {
    const checks = read("src/content/checks.ts");
    expect(BLOCKERS.filter((b) => !checks.includes(b.shows)).map((b) => b.shows)).toEqual([]);
  });
});

describe("AI pre-marking section", () => {
  const documented = AI_MARKING.env.map((v) => v.name);

  it("documents exactly the settings the code reads", () => {
    const config = read("src/ai-marking/config.ts");
    const client = read("src/llm/client.ts");
    const marking = [...new Set(config.match(/AI_MARKING_[A-Z_]+/g) ?? [])];
    // Every AI_MARKING_* setting in the code is documented...
    expect(marking.filter((n) => !documented.includes(n))).toEqual([]);
    // ...and every documented name is one the code reads.
    expect(documented.filter((n) => !config.includes(n) && !client.includes(n))).toEqual([]);
    // The two that switch it on are the ones aiMarkingEnabled() looks at.
    expect(documented.slice(0, 2)).toEqual(["LLM_BASE_URL", "LLM_MODEL"]);
    expect(config).toMatch(/env\.LLM_BASE_URL[\s\S]*env\.LLM_MODEL/);
  });

  it("any other `NAME_LIKE_THIS` in the manual is a name that exists in the source", () => {
    const src = ["src/ai-marking/config.ts", "src/llm/client.ts", "src/ai-marking/runtime.ts"].map(read).join("\n") + screenSource();
    const names = [...new Set(ALL_TEXT.flatMap((s) => [...s.matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)].map((m) => m[1])))];
    expect(names.filter((n) => !src.includes(n))).toEqual([]);
  });

  it("the log line the manual tells people to look for is the one the worker writes", () => {
    expect(AI_MARKING.verify.join("\n")).toContain("[ai-marking] worker started");
    expect(read("src/ai-marking/runtime.ts")).toContain("[ai-marking] worker started");
  });

  it("'both set, or it is off' is what the code does", () => {
    const url = "http://litellm.test/v1";
    expect(aiMarkingEnabled({})).toBe(false);
    expect(aiMarkingEnabled({ LLM_BASE_URL: url })).toBe(false);
    expect(aiMarkingEnabled({ LLM_MODEL: "m" })).toBe(false);
    expect(aiMarkingEnabled({ LLM_BASE_URL: url, LLM_MODEL: " " })).toBe(false);
    expect(aiMarkingEnabled({ LLM_BASE_URL: url, LLM_MODEL: "m" })).toBe(true);
  });
});

describe("aiMarkingStatus", () => {
  it("is off without the settings, and then names no model", () => {
    expect(aiMarkingStatus({})).toEqual({ enabled: false, model: null });
    expect(aiMarkingStatus({ LLM_BASE_URL: "http://x/v1" })).toEqual({ enabled: false, model: null });
    expect(aiMarkingStatus({ LLM_MODEL: "studio/main" })).toEqual({ enabled: false, model: null });
  });

  it("is on with both, and gives the model name only: not the address, not the key", () => {
    const s = aiMarkingStatus({ LLM_BASE_URL: "http://secret-host:4000/v1", LLM_MODEL: " studio/main ", LLM_API_KEY: "sk-secret" });
    expect(s).toEqual({ enabled: true, model: "studio/main" });
    expect(JSON.stringify(s)).not.toMatch(/secret/);
  });
});

describe("the rendered manual", () => {
  const off = renderToStaticMarkup(createElement(Manual, { ai: { enabled: false, model: null } }));
  const on = renderToStaticMarkup(createElement(Manual, { ai: { enabled: true, model: "studio/main" } }));

  it("always has the AI pre-marking section, with the enabling steps, whether or not it is on", () => {
    for (const html of [off, on]) {
      expect(html).toContain('id="ai-marking"');
      expect(html).toContain("技术人员：怎么启用 / 关闭");
      for (const v of AI_MARKING.env) expect(html).toContain(v.name);
    }
  });

  it("shows the state it is in", () => {
    // The first role="status" paragraph is the status line; other text in the manual mentions both words.
    const line = (html: string) => html.match(/<p role="status"[^>]*>(.*?)<\/p>/)?.[1] ?? "";
    expect(line(off)).toContain("未启用");
    expect(line(off)).not.toContain("已启用");
    expect(line(on)).toContain("已启用");
    expect(line(on)).toContain("studio/main");
    expect(line(on)).not.toContain("未启用");
  });

  it("has every page entry and every task, and the contents links go somewhere", () => {
    for (const key of Object.keys(PAGE_HELP)) expect(on).toContain(`id="page-${key}"`);
    for (const t of TASKS) expect(on).toContain(`id="task-${t.id}"`);
    const targets = [...on.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThan(0);
    for (const id of targets) expect(on).toContain(`id="${id}"`);
  });
});

describe("parseHelp", () => {
  it("splits plain text, 「labels」 and `code`", () => {
    expect(parseHelp("点「保存」，设 `LLM_MODEL` 即可")).toEqual([
      { kind: "text", text: "点" },
      { kind: "label", text: "保存" },
      { kind: "text", text: "，设 " },
      { kind: "code", text: "LLM_MODEL" },
      { kind: "text", text: " 即可" },
    ]);
  });

  it("leaves plain text and unbalanced marks alone", () => {
    expect(parseHelp("")).toEqual([]);
    expect(parseHelp("没有标记")).toEqual([{ kind: "text", text: "没有标记" }]);
    expect(parseHelp("缺了右括号「保存")).toEqual([{ kind: "text", text: "缺了右括号「保存" }]);
  });

  it("does not turn markup in the text into elements", () => {
    const html = renderToStaticMarkup(createElement(HelpText, null, "<b>粗</b>「<i>x</i>」"));
    expect(html).not.toMatch(/<b>|<i>/);
    expect(html).toContain("&lt;b&gt;");
  });
});
