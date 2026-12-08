import { assertSelfHosted } from "./hosts";

/**
 * Speech synthesis and recognition over the OpenAI-compatible audio endpoints that self-hosted
 * servers provide (`/audio/speech`, `/audio/transcriptions`). Like the text model client, the address
 * and model names come from the environment, nothing is hard-coded, and a host that is not ours is
 * refused (see hosts.ts). Calls are made one at a time by the caller: the machine behind them swaps models in and
 * out of memory and is shared.
 *
 *   TTS_BASE_URL    e.g. http://100.64.0.1:8000/v1   (required)
 *   TTS_MODEL       the speech model                  (required)
 *   TTS_API_KEY     Bearer token                      (optional)
 *   TTS_TIMEOUT_MS  per request, default 180000
 *   ASR_BASE_URL    default: TTS_BASE_URL
 *   ASR_MODEL       the recognition model             (required for the quality check)
 *   ASR_API_KEY     default: TTS_API_KEY
 */

export type AudioConfig = { baseUrl: string; model: string; apiKey: string | null; timeoutMs: number };

function config(env: Record<string, string | undefined>, prefix: "TTS" | "ASR"): AudioConfig {
  const baseUrl = (env[`${prefix}_BASE_URL`] ?? (prefix === "ASR" ? env.TTS_BASE_URL : undefined))?.trim().replace(/\/+$/, "");
  const model = env[`${prefix}_MODEL`]?.trim();
  if (!baseUrl || !model) throw new Error(`${prefix}_BASE_URL and ${prefix}_MODEL must be set (an OpenAI-compatible audio endpoint of our own, and its model name)`);
  assertSelfHosted(baseUrl, `${prefix}_BASE_URL`, env);
  const raw = env.TTS_TIMEOUT_MS?.trim();
  const timeoutMs = raw ? Number(raw) : 180_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new Error(`TTS_TIMEOUT_MS must be a positive integer, got "${raw}"`);
  return { baseUrl, model, apiKey: (env[`${prefix}_API_KEY`] ?? env.TTS_API_KEY)?.trim() || null, timeoutMs };
}

export const ttsConfigFromEnv = (env: Record<string, string | undefined> = process.env) => config(env, "TTS");
export const asrConfigFromEnv = (env: Record<string, string | undefined> = process.env) => config(env, "ASR");

interface Deps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelayMs?: number;
}

const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504]);
const ATTEMPTS = 3;
/** Anything shorter than this is not a recording. */
const MIN_AUDIO_BYTES = 200;

function request(cfg: AudioConfig, deps: Deps) {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const delay = deps.retryDelayMs ?? 2000;
  const redact = (t: string) => (cfg.apiKey ? t.split(cfg.apiKey).join("[redacted]") : t);

  /** One call with retries on network errors and temporary failures. Returns the response, which is ok. */
  return async function call(path: string, init: { method: string; headers?: Record<string, string>; body?: BodyInit }): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${cfg.baseUrl}${path}`, {
          ...init,
          headers: { ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}), ...init.headers },
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
      } catch (e) {
        if (attempt < ATTEMPTS) {
          await sleep(delay * attempt);
          continue;
        }
        throw new Error(redact(`audio request to ${path} failed: ${e instanceof Error ? e.message : String(e)}`));
      }
      if (res.ok) return res;
      const detail = (await res.text()).slice(0, 300);
      if (TRANSIENT.has(res.status) && attempt < ATTEMPTS) {
        await sleep(delay * attempt);
        continue;
      }
      throw new Error(redact(`audio request to ${path} failed: HTTP ${res.status} ${detail}`));
    }
  };
}

export interface SpeechClient {
  readonly description: string;
  readonly model: string;
  /** Speaks `text` in `voice`; resolves to an encoded audio file (mp3). */
  speak(args: { text: string; voice: string; model?: string }): Promise<Buffer>;
  /** Voices the server offers for a model. Best effort: servers differ in how they list them. */
  voices(model?: string): Promise<string[]>;
}

export function createSpeechClient(cfg: AudioConfig, deps: Deps = {}): SpeechClient {
  const call = request(cfg, deps);
  return {
    description: `${cfg.model} @ ${new URL(cfg.baseUrl).host}`,
    model: cfg.model,

    async speak({ text, voice, model }) {
      const res = await call("/audio/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: model ?? cfg.model, input: text, voice, response_format: "mp3" }),
      });
      if ((res.headers.get("content-type") ?? "").includes("json")) throw new Error(`speech request returned JSON instead of audio: ${(await res.text()).slice(0, 200)}`);
      const audio = Buffer.from(await res.arrayBuffer());
      if (audio.length < MIN_AUDIO_BYTES) throw new Error(`speech request returned ${audio.length} bytes, not a recording`);
      return audio;
    },

    async voices(model) {
      const res = await call(`/audio/voices?model=${encodeURIComponent(model ?? cfg.model)}`, { method: "GET" });
      const body = (await res.json()) as unknown;
      const list = Array.isArray(body) ? body : ((body as { voices?: unknown; data?: unknown }).voices ?? (body as { data?: unknown }).data);
      if (!Array.isArray(list)) return [];
      return list.flatMap((v) => (typeof v === "string" ? [v] : v && typeof v === "object" ? [String((v as { id?: unknown; name?: unknown; voice?: unknown }).id ?? (v as { name?: unknown }).name ?? (v as { voice?: unknown }).voice ?? "")].filter(Boolean) : []));
    },
  };
}

export interface Transcriber {
  readonly description: string;
  readonly model: string;
  transcribe(audio: Buffer, filename?: string): Promise<string>;
}

export function createTranscriber(cfg: AudioConfig, deps: Deps = {}): Transcriber {
  const call = request(cfg, deps);
  return {
    description: `${cfg.model} @ ${new URL(cfg.baseUrl).host}`,
    model: cfg.model,

    async transcribe(audio, filename = "clip.mp3") {
      const form = new FormData();
      form.append("model", cfg.model);
      form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/mpeg" }), filename);
      const res = await call("/audio/transcriptions", { method: "POST", body: form });
      const body = (await res.json()) as { text?: unknown };
      if (typeof body.text !== "string") throw new Error("transcription reply has no text");
      return body.text.trim();
    },
  };
}
