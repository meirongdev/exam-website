import { describe, expect, it } from "vitest";
import { assertSelfHosted, isSelfHostedHost } from "./hosts";
import { asrConfigFromEnv, createSpeechClient, createTranscriber, ttsConfigFromEnv, type AudioConfig } from "./client";

const cfg: AudioConfig = { baseUrl: "http://10.0.0.5:8000/v1", model: "speech-model", apiKey: "sk-secret", timeoutMs: 5000 };
const audio = Buffer.alloc(500, 1);
const fast = { sleep: async () => {}, retryDelayMs: 0 };

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { fn, calls };
}

describe("isSelfHostedHost", () => {
  it.each(["localhost", "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.9", "100.64.0.1", "100.89.15.120", "100.127.0.1", "[::1]", "fd7a:115c:a1e0::1", "m2.tail1234.ts.net", "apps.local", "litellm.llm.svc", "garage.garage.svc.cluster.local"])("%s is ours", (h) => {
    expect(isSelfHostedHost(h)).toBe(true);
  });

  it.each(["api.openai.com", "8.8.8.8", "172.32.0.1", "100.128.0.1", "100.63.0.1", "192.169.0.1", "example.com", "10.0.0.256", "2606:4700::1"])("%s is not", (h) => {
    expect(isSelfHostedHost(h)).toBe(false);
  });

  it("takes extra hosts and suffixes from the setting", () => {
    expect(isSelfHostedHost("tts.example.com", ["tts.example.com"])).toBe(true);
    expect(isSelfHostedHost("tts.lab.example.com", [".lab.example.com"])).toBe(true);
    expect(isSelfHostedHost("evil.example.com", [".lab.example.com"])).toBe(false);
    expect(isSelfHostedHost("x.example.com", [""])).toBe(false);
  });

  it("refuses with a message that names the setting", () => {
    expect(() => assertSelfHosted("https://api.openai.com/v1", "TTS_BASE_URL", {})).toThrow(/TTS_BASE_URL points at api\.openai\.com/);
    expect(() => assertSelfHosted("not a url", "TTS_BASE_URL", {})).toThrow(/not a URL/);
    expect(() => assertSelfHosted("https://tts.example.com/v1", "TTS_BASE_URL", { SELF_HOSTED_HOSTS: "tts.example.com" })).not.toThrow();
  });
});

describe("config from the environment", () => {
  const env = { TTS_BASE_URL: "http://100.64.0.1:8000/v1/", TTS_MODEL: "s", ASR_MODEL: "a", TTS_API_KEY: "k" };

  it("reads the speech settings and falls back for recognition", () => {
    expect(ttsConfigFromEnv(env)).toEqual({ baseUrl: "http://100.64.0.1:8000/v1", model: "s", apiKey: "k", timeoutMs: 180_000 });
    expect(asrConfigFromEnv(env)).toMatchObject({ baseUrl: "http://100.64.0.1:8000/v1", model: "a", apiKey: "k" });
  });

  it("needs both address and model, refuses a host that is not ours, and a bad timeout", () => {
    expect(() => ttsConfigFromEnv({ TTS_MODEL: "s" })).toThrow(/TTS_BASE_URL and TTS_MODEL/);
    expect(() => asrConfigFromEnv({ TTS_BASE_URL: "http://100.64.0.1/v1" })).toThrow(/ASR_BASE_URL and ASR_MODEL/);
    expect(() => ttsConfigFromEnv({ ...env, TTS_BASE_URL: "https://api.example.com/v1" })).toThrow(/not one of our own hosts/);
    expect(() => ttsConfigFromEnv({ ...env, TTS_TIMEOUT_MS: "0" })).toThrow(/TTS_TIMEOUT_MS/);
  });
});

describe("speech client", () => {
  it("posts the text, voice and model, asking for mp3, and returns the audio", async () => {
    const { fn, calls } = fakeFetch(() => new Response(audio, { headers: { "content-type": "audio/mpeg" } }));
    const client = createSpeechClient(cfg, { fetch: fn, ...fast });
    expect(await client.speak({ text: "Hello there.", voice: "UK_George" })).toEqual(audio);
    expect(calls[0].url).toBe("http://10.0.0.5:8000/v1/audio/speech");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ model: "speech-model", input: "Hello there.", voice: "UK_George", response_format: "mp3" });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer sk-secret");
  });

  it("can use another model for one call", async () => {
    const { fn, calls } = fakeFetch(() => new Response(audio));
    await createSpeechClient(cfg, { fetch: fn, ...fast }).speak({ text: "x", voice: "v", model: "other" });
    expect(JSON.parse(calls[0].init.body as string).model).toBe("other");
  });

  it("retries a temporary failure and then succeeds", async () => {
    let n = 0;
    const { fn, calls } = fakeFetch(() => (++n < 3 ? new Response("busy", { status: 503 }) : new Response(audio)));
    expect((await createSpeechClient(cfg, { fetch: fn, ...fast }).speak({ text: "x", voice: "v" })).length).toBe(500);
    expect(calls).toHaveLength(3);
  });

  it("retries a dropped connection, and gives up after three tries", async () => {
    const { fn, calls } = fakeFetch(() => {
      throw new Error("connection reset");
    });
    await expect(createSpeechClient(cfg, { fetch: fn, ...fast }).speak({ text: "x", voice: "v" })).rejects.toThrow(/connection reset/);
    expect(calls).toHaveLength(3);
  });

  it("does not retry a refusal, and never prints the key", async () => {
    const { fn, calls } = fakeFetch(() => new Response("bad key sk-secret", { status: 401 }));
    const err = await createSpeechClient(cfg, { fetch: fn, ...fast }).speak({ text: "x", voice: "v" }).catch((e: Error) => e);
    expect((err as Error).message).toContain("HTTP 401");
    expect((err as Error).message).not.toContain("sk-secret");
    expect(calls).toHaveLength(1);
  });

  it("rejects an answer that is JSON, or too small to be a recording", async () => {
    const json = fakeFetch(() => new Response('{"error":"no such voice"}', { headers: { "content-type": "application/json" } }));
    await expect(createSpeechClient(cfg, { fetch: json.fn, ...fast }).speak({ text: "x", voice: "v" })).rejects.toThrow(/JSON instead of audio/);
    const tiny = fakeFetch(() => new Response(Buffer.alloc(20)));
    await expect(createSpeechClient(cfg, { fetch: tiny.fn, ...fast }).speak({ text: "x", voice: "v" })).rejects.toThrow(/not a recording/);
  });

  it("lists voices however the server shapes the list", async () => {
    const shapes: unknown[] = [{ model: "m", voices: ["A", "B"] }, ["A", "B"], { data: [{ id: "A" }, { name: "B" }] }, { voices: [{ voice: "A" }, "B", 7] }];
    for (const shape of shapes) {
      const { fn } = fakeFetch(() => Response.json(shape));
      expect(await createSpeechClient(cfg, { fetch: fn, ...fast }).voices()).toEqual(["A", "B"]);
    }
    const { fn, calls } = fakeFetch(() => Response.json({}));
    expect(await createSpeechClient(cfg, { fetch: fn, ...fast }).voices("some/model")).toEqual([]);
    expect(calls[0].url).toBe("http://10.0.0.5:8000/v1/audio/voices?model=some%2Fmodel");
  });
});

describe("transcriber", () => {
  it("uploads the clip with the model name and returns the text", async () => {
    const { fn, calls } = fakeFetch(() => Response.json({ text: "  hello there  " }));
    const text = await createTranscriber({ ...cfg, model: "asr-model" }, { fetch: fn, ...fast }).transcribe(audio, "cue.mp3");
    expect(text).toBe("hello there");
    expect(calls[0].url).toBe("http://10.0.0.5:8000/v1/audio/transcriptions");
    const form = calls[0].init.body as FormData;
    expect(form.get("model")).toBe("asr-model");
    expect((form.get("file") as File).name).toBe("cue.mp3");
  });

  it("fails on a reply without text", async () => {
    const { fn } = fakeFetch(() => Response.json({ result: "x" }));
    await expect(createTranscriber(cfg, { fetch: fn, ...fast }).transcribe(audio)).rejects.toThrow(/no text/);
  });
});
