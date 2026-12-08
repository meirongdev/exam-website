import { createHash } from "node:crypto";
import { MAX_SERVED_ENTRY_BYTES } from "@/storage/store";

/**
 * Listening audio is made outside the site (synthesized and encoded, see docs/listening-plan.md),
 * stored in the object store, and linked from `parts.audio_asset`. The site never receives an
 * upload: `pnpm attach-audio` puts the files in the store and updates the links. Pure helpers here;
 * the part that touches the store and the database is attach-audio.ts.
 */

/**
 * One Part's audio may not exceed what the serving cache can hold (`MAX_SERVED_ENTRY_BYTES`), so every
 * request for it is answered from memory. 8 MB is about 17 minutes of 64 kbps mono.
 */
export const MAX_AUDIO_BYTES = MAX_SERVED_ENTRY_BYTES;

/** The Part number a file name is for: `part-1.mp3`, `Part_3.mp3`, `ket1 part 2.mp3`. Null when it is missing or ambiguous. */
export function partNumberFromFilename(name: string): number | null {
  const found = [...name.matchAll(/part[-_ ]?(\d+)(?!\d)/gi)].map((m) => Number(m[1]));
  const unique = [...new Set(found)];
  return unique.length === 1 && unique[0] >= 1 ? unique[0] : null;
}

/**
 * Does this look like an MP3: an MPEG audio frame header (Layer III) at the start, or an ID3v2 tag
 * that is followed by one. Reads only the first bytes. It is a sanity check that what was
 * handed over is audio and not a renamed file, not a validator of the whole stream.
 */
export function looksLikeMp3(bytes: Uint8Array): boolean {
  const frameAt = (i: number) => {
    if (i < 0 || i + 4 > bytes.length) return false;
    const b1 = bytes[i + 1];
    const version = (b1 >> 3) & 3; // 1 is reserved
    const layer = (b1 >> 1) & 3; // 1 = Layer III
    const bitrate = bytes[i + 2] >> 4; // 0 = free, 15 = invalid
    const rate = (bytes[i + 2] >> 2) & 3; // 3 = reserved
    return bytes[i] === 0xff && (b1 & 0xe0) === 0xe0 && version !== 1 && layer === 1 && bitrate !== 15 && rate !== 3;
  };
  if (bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const sizeBytes = [bytes[6], bytes[7], bytes[8], bytes[9]];
    if (sizeBytes.some((b) => b & 0x80)) return false; // a syncsafe integer never has the top bit set
    const size = (sizeBytes[0] << 21) | (sizeBytes[1] << 14) | (sizeBytes[2] << 7) | sizeBytes[3];
    const footer = bytes[5] & 0x10 ? 10 : 0;
    return frameAt(10 + size + footer);
  }
  return frameAt(0);
}

/**
 * The key a Part's audio is stored under. The name carries a hash of the bytes, so the same
 * bytes always have the same key and different bytes never share one: the file behind a URL cannot
 * change, which is what lets browsers and the server cache it without ever asking again.
 */
export function audioKey(slug: string, part: number, bytes: Uint8Array): string {
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  return `tests/${slug}/audio/listening-part${part}-${hash}.mp3`;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
