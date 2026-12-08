import { createHash } from "node:crypto";
import { z } from "zod";
import { SAMPLE_RATE } from "./timeline";
import type { RoleKey } from "./plan";

/**
 * Who speaks with which voice, and how each voice is treated after synthesis. Configuration, kept in
 * `scripts/listening/voices.json` and settled by listening to the `audition` samples. Voice names are
 * what the speech server calls them; the model names are NOT here but in the environment (TTS_MODEL,
 * and TTS_MODEL_SECONDARY for roles that use a second model).
 *
 * `tempo` slows (<1) or speeds up the recording after synthesis: speech models talk faster than a
 * learner at this level can follow. `pitch` is in semitones and exists so that two speakers of the same
 * sex can have the same voice and still be told apart. `gainDb` is added after the level of every cue is evened out.
 */

export const VoiceRole = z.object({
  model: z.enum(["primary", "secondary"]).default("primary"),
  voice: z.string().min(1),
  tempo: z.number().min(0.5).max(1.5).default(1),
  pitch: z.number().min(-6).max(6).default(0),
  gainDb: z.number().min(-12).max(12).default(0),
});
export type VoiceRole = z.infer<typeof VoiceRole>;

export const ROLE_KEYS = ["narrator", "f1", "f2", "m1", "m2"] as const satisfies readonly RoleKey[];

export const VoicesConfig = z.object({
  version: z.literal(1),
  /** Free text for whoever edits the file (JSON has no comments). */
  notes: z.string().optional(),
  roles: z.object({ narrator: VoiceRole, f1: VoiceRole, f2: VoiceRole, m1: VoiceRole, m2: VoiceRole }),
  /** Voices to try in `audition`, in addition to the configured ones. */
  candidates: z.array(z.string()).default([]),
});
export type VoicesConfig = z.infer<typeof VoicesConfig>;

/** A short fingerprint of the configuration, recorded in audio.json so a changed voice setup is visible. */
export function voicesHash(cfg: VoicesConfig): string {
  return createHash("sha1").update(JSON.stringify(cfg.roles)).digest("hex").slice(0, 12);
}

/**
 * The name under which a synthesized cue is cached: the same words in the same voice from the same
 * model are never asked for twice, across Parts and across tests.
 */
export function cueCacheKey(model: string, voice: string, spoken: string): string {
  return createHash("sha1").update(JSON.stringify(["mp3", model, voice, spoken])).digest("hex");
}

const num = (n: number) => String(Number(n.toFixed(5)));

/**
 * ffmpeg filters that turn a decoded clip into the role's sound: to the working sample rate, then
 * tempo and pitch. A pitch change by `p` semitones multiplies the rate by 2^(p/12) (which also speeds the clip up by that
 * factor), so the tempo filter is told to take that back.
 */
export function roleFilters(role: Pick<VoiceRole, "tempo" | "pitch">): string[] {
  const filters = [`aresample=${SAMPLE_RATE}`];
  const factor = 2 ** (role.pitch / 12);
  if (role.pitch !== 0) filters.push(`asetrate=${num(SAMPLE_RATE * factor)}`, `aresample=${SAMPLE_RATE}`);
  const tempo = role.tempo / factor;
  if (Math.abs(tempo - 1) > 1e-6) filters.push(`atempo=${num(tempo)}`);
  return filters;
}
