import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { RenderedPage } from "@/ingest/render";
import type { LlmClient, LlmPart } from "@/llm/client";
import { ListeningScript, ScriptPart } from "./schema";

/**
 * Reads the listening transcript from the scanned answer key with the configured (self-hosted)
 * vision model, one Part at a time: a Part is short enough to be copied faithfully, a failed Part can
 * be asked again alone, and a mistake in one cannot spread to another. The result is a draft: it is
 * written to `script.json` for a person to read against the scan, and checked against the test before
 * any audio is made (check.ts).
 */

const PROMPTS_DIR = path.join(process.cwd(), "src", "listening", "prompts");

export function extractPrompt(part: number): string {
  return fs.readFileSync(path.join(PROMPTS_DIR, "extract-script.md"), "utf8").replaceAll("{{part}}", String(part));
}

const PartReply = z.object({ testNumber: z.number().int().positive().nullable(), part: ScriptPart });

function imageBlocks(pages: RenderedPage[]): LlmPart[] {
  return pages.flatMap((p): LlmPart[] => [
    { type: "text", text: `Page ${p.page}:` },
    { type: "image", mediaType: "image/png", base64: p.png.toString("base64") },
  ]);
}

export async function extractScriptPart(client: LlmClient, pages: RenderedPage[], part: number): Promise<{ testNumber: number | null; part: ScriptPart }> {
  const reply = await client.parse(PartReply, extractPrompt(part), [...imageBlocks(pages), { type: "text", text: `Transcribe Part ${part} of the listening recording.` }]);
  const parsed = PartReply.parse(reply);
  if (parsed.part.number !== part) throw new Error(`asked for Part ${part}, the model returned Part ${parsed.part.number}`);
  return parsed;
}

/** All the Parts, in order. `onPart` reports progress; a Part that fails stops the run with its number in the message. */
export async function extractScript(client: LlmClient, pages: RenderedPage[], parts: number[], onPart?: (part: number, result: ScriptPart) => void): Promise<ListeningScript> {
  const done: ScriptPart[] = [];
  let testNumber: number | null = null;
  for (const n of parts) {
    let r;
    try {
      r = await extractScriptPart(client, pages, n);
    } catch (e) {
      throw new Error(`Part ${n}: ${e instanceof Error ? e.message : String(e)}`);
    }
    testNumber ??= r.testNumber;
    done.push(r.part);
    onPart?.(n, r.part);
  }
  return ListeningScript.parse({ testNumber, parts: done });
}
