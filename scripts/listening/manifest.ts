import { z } from "zod";

/**
 * `audio.json`: what was built, with what. A changed model, voice setup or rule set shows up here, so
 * it is known which Parts are due for a rebuild. Times are in seconds from the start of the Part's file.
 */

/** `text` is what is said, as written in the transcript (the subtitle); null for a pause. */
export const ManifestSpan = z.object({ tag: z.string(), role: z.string().nullable(), text: z.string().nullable(), start: z.number(), end: z.number() });
export type ManifestSpan = z.infer<typeof ManifestSpan>;

export const ManifestPart = z.object({
  part: z.number().int(),
  file: z.string(),
  bytes: z.number().int(),
  sha256: z.string(),
  seconds: z.number(),
  words: z.number().int(),
  spans: z.array(ManifestSpan),
});
export type ManifestPart = z.infer<typeof ManifestPart>;

export const AudioManifest = z.object({
  version: z.literal(1),
  slug: z.string(),
  builtAt: z.string(),
  models: z.object({ primary: z.string(), secondary: z.string().nullable() }),
  voicesHash: z.string(),
  normalizeVersion: z.number().int(),
  planVersion: z.number().int(),
  parts: z.array(ManifestPart),
});
export type AudioManifest = z.infer<typeof AudioManifest>;
