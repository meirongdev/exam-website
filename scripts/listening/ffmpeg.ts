import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SAMPLE_RATE } from "@/listening/timeline";
import { MP3_KBPS, TARGET_LUFS, TRUE_PEAK_DB, type Codec } from "./codec";

/**
 * The ffmpeg implementation of Codec. Audio goes in and out through pipes, nothing but the encoded
 * Part touches the disk (and that only to get a correct length header, which a pipe cannot seek back to write).
 */

const BASE = ["-hide_banner", "-nostdin", "-loglevel"];

function run(args: string[], input: Buffer | null, logLevel = "error"): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [...BASE, logLevel, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("error", (e) => reject(new Error(`could not run ffmpeg: ${e.message} (brew install ffmpeg)`)));
    child.on("close", (code) => {
      const stderr = Buffer.concat(err).toString("utf8");
      if (code === 0) resolve({ stdout: Buffer.concat(out), stderr });
      else reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split("\n").slice(-4).join(" | ")}`));
    });
    // ffmpeg may stop reading early (bad input); the exit code says why, the broken pipe does not matter.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? undefined);
  });
}

export async function ffmpegAvailable(): Promise<boolean> {
  try {
    await run(["-version"], null);
    return true;
  } catch {
    return false;
  }
}

const pcmBuffer = (samples: Int16Array) => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
const toSamples = (buf: Buffer) => new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 2)));
const PCM_IN = ["-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0"];

/** The numbers from the JSON that loudnorm prints in its measuring pass. */
function parseLoudnorm(stderr: string): { input_i: number; input_tp: number; input_lra: number; input_thresh: number; target_offset: number } {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("ffmpeg's loudness measurement printed nothing");
  const j = JSON.parse(stderr.slice(start, end + 1)) as Record<string, string>;
  const n = (k: string) => Number(j[k]);
  const out = { input_i: n("input_i"), input_tp: n("input_tp"), input_lra: n("input_lra"), input_thresh: n("input_thresh"), target_offset: n("target_offset") };
  if (Object.values(out).some((v) => Number.isNaN(v))) throw new Error("ffmpeg's loudness measurement is not numbers");
  return out;
}

const LOUDNORM = `I=${TARGET_LUFS}:TP=${TRUE_PEAK_DB}:LRA=11`;

async function measure(args: string[], input: Buffer): Promise<ReturnType<typeof parseLoudnorm>> {
  const { stderr } = await run([...args, "-af", `loudnorm=${LOUDNORM}:print_format=json`, "-f", "null", "-"], input, "info");
  return parseLoudnorm(stderr);
}

export const ffmpegCodec: Codec = {
  async decode(audio, filters = []) {
    const { stdout } = await run(["-i", "pipe:0", ...(filters.length ? ["-af", filters.join(",")] : []), "-f", "s16le", "-ac", "1", "-ar", String(SAMPLE_RATE), "pipe:1"], audio);
    return toSamples(stdout);
  },

  async encode(samples) {
    const pcm = pcmBuffer(samples);
    // Two passes: measure, then apply a plain gain (linear mode) so the level does not pump in the long pauses.
    const m = await measure(PCM_IN, pcm);
    if (!Number.isFinite(m.input_i)) throw new Error("the Part is silent: nothing to level");
    const filter = `loudnorm=${LOUDNORM}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listening-"));
    const file = path.join(dir, "part.mp3");
    try {
      // `-write_xing 1` is the default: a Xing/Info header with the real length, which a pipe could not take.
      await run([...PCM_IN, "-af", filter, "-ar", String(SAMPLE_RATE), "-ac", "1", "-c:a", "libmp3lame", "-b:a", `${MP3_KBPS}k`, "-f", "mp3", "-y", file], pcm);
      return fs.readFileSync(file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },

  async loudness(audio) {
    const m = await measure(["-i", "pipe:0"], audio);
    return { integrated: m.input_i, truePeak: m.input_tp };
  },
};
