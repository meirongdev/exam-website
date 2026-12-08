import { describe, expect, it } from "vitest";
import { isImmutableKey, normalizeAssetKey } from "@/storage/store";
import { audioKey, looksLikeMp3, MAX_AUDIO_BYTES, partNumberFromFilename } from "./audio";

/** One MPEG-1 Layer III frame header: 128 kbit/s, 44.1 kHz, stereo. */
const FRAME = [0xff, 0xfb, 0x90, 0x00];

function id3(size: number, extra: { footer?: boolean } = {}): number[] {
  const s = [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
  return [0x49, 0x44, 0x33, 4, 0, extra.footer ? 0x10 : 0, ...s];
}

describe("partNumberFromFilename", () => {
  it.each([
    ["part-1.mp3", 1],
    ["Part_3.mp3", 3],
    ["PART 5.MP3", 5],
    ["part2.mp3", 2],
    ["ket10-test-1 part-4 v2.mp3", 4],
    ["part-2-final.mp3", 2],
    ["part-2 (copy of part-2).mp3", 2], // the same Part twice is not ambiguous
  ])("%s → Part %i", (name, part) => {
    expect(partNumberFromFilename(name)).toBe(part);
  });

  it.each(["audio.mp3", "p1.mp3", "part-.mp3", "part-1-part-2.mp3", "part-0.mp3", "1.mp3"])("%s → none", (name) => {
    expect(partNumberFromFilename(name)).toBeNull();
  });
});

describe("looksLikeMp3", () => {
  it("accepts a bare frame header", () => {
    expect(looksLikeMp3(Uint8Array.from([...FRAME, 0, 0, 0]))).toBe(true);
  });

  it("accepts an ID3v2 tag followed by a frame, with and without a footer", () => {
    const tag = id3(20);
    expect(looksLikeMp3(Uint8Array.from([...tag, ...new Array(20).fill(0), ...FRAME]))).toBe(true);
    const withFooter = id3(20, { footer: true });
    expect(looksLikeMp3(Uint8Array.from([...withFooter, ...new Array(20 + 10).fill(0), ...FRAME]))).toBe(true);
  });

  it("rejects an ID3 tag that is not followed by a frame, or is cut off", () => {
    expect(looksLikeMp3(Uint8Array.from([...id3(20), ...new Array(30).fill(0)]))).toBe(false);
    expect(looksLikeMp3(Uint8Array.from([...id3(1000), ...FRAME]))).toBe(false);
    expect(looksLikeMp3(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0x80, 0, 0, 0, ...FRAME]))).toBe(false); // size with the top bit set
  });

  it("rejects other formats, empty and short input", () => {
    expect(looksLikeMp3(new Uint8Array())).toBe(false);
    expect(looksLikeMp3(Uint8Array.from([0xff, 0xfb]))).toBe(false);
    expect(looksLikeMp3(Buffer.from("RIFF....WAVEfmt "))).toBe(false); // WAV
    expect(looksLikeMp3(Buffer.from("%PDF-1.7\n"))).toBe(false);
    expect(looksLikeMp3(Uint8Array.from([0xff, 0xf1, 0x50, 0x80]))).toBe(false); // AAC (ADTS): layer bits are 00
    expect(looksLikeMp3(Uint8Array.from([0xff, 0xfb, 0xf0, 0x00]))).toBe(false); // invalid bitrate index
    expect(looksLikeMp3(Uint8Array.from([0xff, 0xfb, 0x9c, 0x00]))).toBe(false); // reserved sample rate
    expect(looksLikeMp3(Uint8Array.from([0xff, 0xeb, 0x90, 0x00]))).toBe(false); // reserved version
  });
});

describe("audioKey", () => {
  const a = Buffer.from("one");
  const b = Buffer.from("two");

  it("names the file after its bytes: same bytes, same key; other bytes, other key", () => {
    expect(audioKey("ket-1", 2, a)).toBe(audioKey("ket-1", 2, Buffer.from("one")));
    expect(audioKey("ket-1", 2, a)).not.toBe(audioKey("ket-1", 2, b));
  });

  it("separates parts and tests", () => {
    expect(audioKey("ket-1", 1, a)).not.toBe(audioKey("ket-1", 2, a));
    expect(audioKey("ket-1", 1, a)).not.toBe(audioKey("ket-2", 1, a));
  });

  it("is a legal asset key a student may read, and is cached as immutable", () => {
    const key = audioKey("ket10-test-1", 5, a);
    expect(normalizeAssetKey(key)).toBe(key);
    expect(key).toMatch(/^tests\/ket10-test-1\/audio\/listening-part5-[0-9a-f]{12}\.mp3$/);
    expect(isImmutableKey(key)).toBe(true);
  });
});

describe("MAX_AUDIO_BYTES", () => {
  it("is what the serving cache holds", () => {
    expect(MAX_AUDIO_BYTES).toBe(8 * 1024 * 1024);
  });
});
