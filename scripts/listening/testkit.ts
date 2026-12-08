import { SAMPLE_RATE } from "@/listening/timeline";
import type { SpeechClient, Transcriber } from "@/tts/client";
import type { Codec } from "./codec";

/** Stand-ins for the speech server, the recognizer and ffmpeg, so the stages can be tested without any of them. */

const HEADER = Buffer.from([0xff, 0xfb, 0x90, 0x00]); // an MPEG frame header: looksLikeMp3 accepts it

/** "Encoded" audio is the frame header followed by the raw samples. */
export function fakeMp3(samples: Int16Array): Buffer {
  return Buffer.concat([HEADER, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]);
}

export function samplesOf(audio: Buffer): Int16Array {
  const body = audio.subarray(HEADER.length);
  return new Int16Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length - (body.length % 2)));
}

/** A tone of `seconds` with 0.2 s of silence on both sides, like a speech model's padding. */
export function tone(seconds: number, amplitude = 8000): Int16Array {
  const pad = Math.round(0.2 * SAMPLE_RATE);
  const body = Math.round(seconds * SAMPLE_RATE);
  const out = new Int16Array(pad * 2 + body);
  for (let i = 0; i < body; i++) out[pad + i] = Math.round(amplitude * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE));
  return out;
}

type Call = { text: string; voice: string; model?: string };
export type FakeSpeech = SpeechClient & { calls: Call[]; inFlight: { max: number } };

export function fakeSpeech(opts: { secondsPerWord?: number; failures?: number; badFirst?: boolean } = {}): FakeSpeech {
  const calls: Call[] = [];
  const inFlight = { max: 0 };
  let now = 0;
  let failures = opts.failures ?? 0;
  return {
    description: "fake speech",
    model: "fake-tts",
    calls,
    inFlight,
    async speak({ text, voice, model }) {
      calls.push({ text, voice, model });
      now++;
      inFlight.max = Math.max(inFlight.max, now);
      await Promise.resolve();
      now--;
      if (failures > 0) {
        failures--;
        throw new Error("server said no");
      }
      const words = text.split(/\s+/).length;
      // `badFirst`: the first answer is far too short for its words (a cut-off recording)
      const seconds = opts.badFirst && calls.length === 1 ? 0.05 : words * (opts.secondsPerWord ?? 0.4);
      return fakeMp3(tone(seconds));
    },
    async voices() {
      return ["a", "b"];
    },
  };
}

export function fakeTranscriber(reply: (audio: Buffer, filename: string) => string | Promise<string>): Transcriber & { calls: number } {
  const t = {
    description: "fake asr",
    model: "fake-asr",
    calls: 0,
    async transcribe(audio: Buffer, filename = "clip.mp3") {
      t.calls++;
      return reply(audio, filename);
    },
  };
  return t;
}

export function fakeCodec(opts: { loudness?: { integrated: number; truePeak: number }; encodedBytes?: number } = {}): Codec & { decodeFilters: (string[] | undefined)[] } {
  const decodeFilters: (string[] | undefined)[] = [];
  return {
    decodeFilters,
    async decode(audio, filters) {
      decodeFilters.push(filters);
      return samplesOf(audio);
    },
    async encode(samples) {
      const mp3 = fakeMp3(samples);
      return opts.encodedBytes ? Buffer.concat([mp3, Buffer.alloc(opts.encodedBytes)]) : mp3;
    },
    async loudness() {
      return opts.loudness ?? { integrated: -19, truePeak: -2 };
    },
  };
}
