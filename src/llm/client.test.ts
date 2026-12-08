import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLlmClient, extractJson, llmConfigFromEnv, type LlmConfig } from "./client";

const config: LlmConfig = { baseUrl: "http://llm.test/v1", model: "test-vl", apiKey: "secret-key", timeoutMs: 5000, maxTokens: 123 };
const Answer = z.object({ answer: z.string(), confident: z.boolean() });

function reply(content: string, finish = "stop"): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content }, finish_reason: finish }] }), { status: 200 });
}

/** A fetch that returns the given responses in order and records the request bodies. */
function fakeFetch(...responses: (Response | Error)[]) {
  const bodies: Record<string, unknown>[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const queue = [...responses];
  const impl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
    bodies.push(JSON.parse(String(init?.body)));
    const next = queue.shift();
    if (!next) throw new Error("unexpected extra request");
    if (next instanceof Error) throw next;
    return next;
  });
  return { impl: impl as unknown as typeof fetch, bodies, calls };
}

const client = (f: ReturnType<typeof fakeFetch>) =>
  createLlmClient(config, { fetch: f.impl, sleep: async () => {}, retryDelayMs: 0 });

const content = [
  { type: "text" as const, text: "Page 1:" },
  { type: "image" as const, mediaType: "image/png" as const, base64: "QUJD" },
];

describe("llmConfigFromEnv", () => {
  it("requires an endpoint and a model", () => {
    expect(() => llmConfigFromEnv({})).toThrow(/LLM_BASE_URL and LLM_MODEL/);
    expect(() => llmConfigFromEnv({ LLM_BASE_URL: "http://x/v1" })).toThrow(/LLM_BASE_URL and LLM_MODEL/);
  });

  it("applies defaults, trims the URL and treats the key as optional", () => {
    expect(llmConfigFromEnv({ LLM_BASE_URL: " http://x/v1/ ", LLM_MODEL: "m" })).toEqual({
      baseUrl: "http://x/v1",
      model: "m",
      apiKey: null,
      timeoutMs: 600_000,
      maxTokens: 16_000,
    });
  });

  it("reads overrides and rejects bad numbers", () => {
    const env = { LLM_BASE_URL: "http://x/v1", LLM_MODEL: "m", LLM_API_KEY: "k", LLM_TIMEOUT_MS: "1000", LLM_MAX_TOKENS: "50" };
    expect(llmConfigFromEnv(env)).toMatchObject({ apiKey: "k", timeoutMs: 1000, maxTokens: 50 });
    expect(() => llmConfigFromEnv({ ...env, LLM_MAX_TOKENS: "lots" })).toThrow(/LLM_MAX_TOKENS/);
  });
});

describe("extractJson", () => {
  it("accepts plain JSON, code fences, reasoning tags and surrounding prose", () => {
    const want = { a: 1 };
    expect(extractJson('{"a":1}')).toEqual(want);
    expect(extractJson('```json\n{"a":1}\n```')).toEqual(want);
    expect(extractJson('<think>let me see {"x":0}</think>\n{"a":1}')).toEqual(want);
    expect(extractJson('Here you go: {"a":1} Hope that helps.')).toEqual(want);
  });

  it("throws when there is no object", () => {
    expect(() => extractJson("I cannot read this page")).toThrow(/no JSON object/);
  });
});

describe("createLlmClient.parse", () => {
  it("sends an OpenAI-style request and returns validated output", async () => {
    const f = fakeFetch(reply('{"answer":"B","confident":true}'));
    const out = await client(f).parse(Answer, "You are a teacher.", content);

    expect(out).toEqual({ answer: "B", confident: true });
    expect(f.calls[0].url).toBe("http://llm.test/v1/chat/completions");
    expect(f.calls[0].headers.authorization).toBe("Bearer secret-key");

    const body = f.bodies[0] as {
      model: string;
      temperature: number;
      max_tokens: number;
      response_format: { type: string; json_schema: { schema: Record<string, unknown> } };
      messages: { role: string; content: unknown }[];
    };
    expect(body).toMatchObject({ model: "test-vl", temperature: 0, max_tokens: 123 });
    expect(body.response_format.type).toBe("json_schema");
    expect(body.response_format.json_schema.schema).toMatchObject({ type: "object" });
    expect(body.response_format.json_schema.schema).not.toHaveProperty("$schema");
    expect(body.messages[0].role).toBe("system");
    expect(String(body.messages[0].content)).toContain("You are a teacher.");
    expect(String(body.messages[0].content)).toContain('"answer"'); // the schema is in the prompt too
    expect(body.messages[1].content).toEqual([
      { type: "text", text: "Page 1:" },
      { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
    ]);
  });

  it("sends reasoning_effort only when asked, and lets a call lower the token limit", async () => {
    const f = fakeFetch(reply('{"answer":"A","confident":true}'), reply('{"answer":"A","confident":true}'));
    await client(f).parse(Answer, "s", content);
    await client(f).parse(Answer, "s", content, { reasoningEffort: "none", maxTokens: 800 });
    expect(f.bodies[0]).not.toHaveProperty("reasoning_effort");
    expect(f.bodies[0]).toMatchObject({ max_tokens: 123 });
    expect(f.bodies[1]).toMatchObject({ reasoning_effort: "none", max_tokens: 800 });
  });

  it("uses the per-call timeout instead of the configured one", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.signal);
      return reply('{"answer":"A","confident":true}');
    }) as unknown as typeof fetch;
    const spy = vi.spyOn(AbortSignal, "timeout");
    await createLlmClient(config, { fetch: impl }).parse(Answer, "s", content, { timeoutMs: 90 });
    expect(spy).toHaveBeenCalledWith(90);
    spy.mockRestore();
  });

  it("exposes the model name", () => {
    expect(createLlmClient(config).model).toBe("test-vl");
  });

  it("omits the Authorization header when no key is configured", async () => {
    const f = fakeFetch(reply('{"answer":"A","confident":false}'));
    await createLlmClient({ ...config, apiKey: null }, { fetch: f.impl }).parse(Answer, "s", content);
    expect(f.calls[0].headers).not.toHaveProperty("authorization");
  });

  it("accepts a reply wrapped in a code fence and array-style content", async () => {
    const arrayReply = new Response(
      JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: '```json\n{"answer":"C","confident":true}\n```' }] }, finish_reason: "stop" }] }),
    );
    const out = await client(fakeFetch(arrayReply)).parse(Answer, "s", content);
    expect(out.answer).toBe("C");
  });

  it("sends validation errors back to the model once, then succeeds", async () => {
    const f = fakeFetch(reply('{"answer":"B"}'), reply('{"answer":"B","confident":true}'));
    const out = await client(f).parse(Answer, "s", content);

    expect(out).toEqual({ answer: "B", confident: true });
    const retry = f.bodies[1].messages as { role: string; content: string }[];
    expect(retry.at(-2)).toEqual({ role: "assistant", content: '{"answer":"B"}' });
    expect(retry.at(-1)?.role).toBe("user");
    expect(retry.at(-1)?.content).toContain("confident");
  });

  it("gives up after the repair attempt and reports what was wrong", async () => {
    const f = fakeFetch(reply("not json"), reply('{"answer":1,"confident":true}'));
    await expect(client(f).parse(Answer, "s", content)).rejects.toThrow(/did not match the schema[\s\S]*answer/);
    expect(f.impl).toHaveBeenCalledTimes(2);
  });

  it("stops sending response_format after a server rejects it", async () => {
    const rejected = new Response('{"error":"response_format json_schema is not supported"}', { status: 400 });
    const f = fakeFetch(rejected, reply('{"answer":"A","confident":true}'), reply('{"answer":"B","confident":true}'));
    const c = client(f);

    await c.parse(Answer, "s", content);
    await c.parse(Answer, "s", content);

    expect(f.bodies[0]).toHaveProperty("response_format");
    expect(f.bodies[1]).not.toHaveProperty("response_format");
    expect(f.bodies[2]).not.toHaveProperty("response_format");
  });

  it("retries transient failures but not client errors", async () => {
    const flaky = fakeFetch(new Response("busy", { status: 503 }), new Error("socket hang up"), reply('{"answer":"A","confident":true}'));
    expect((await client(flaky).parse(Answer, "s", content)).answer).toBe("A");

    const denied = fakeFetch(new Response("bad key", { status: 401 }));
    await expect(client(denied).parse(Answer, "s", content)).rejects.toThrow(/HTTP 401 bad key/);
    expect(denied.impl).toHaveBeenCalledTimes(1);

    const down = fakeFetch(new Response("", { status: 503 }), new Response("", { status: 503 }), new Response("", { status: 503 }));
    await expect(client(down).parse(Answer, "s", content)).rejects.toThrow(/HTTP 503/);
  });

  it("never puts the API key into an error message, even if the server echoes it", async () => {
    const echo = fakeFetch(new Response(`invalid key: ${config.apiKey}`, { status: 401 }));
    const err = await client(echo).parse(Answer, "s", content).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("HTTP 401");
    expect((err as Error).message).not.toContain(config.apiKey!);

    const down = fakeFetch(...[1, 2, 3].map(() => new Error(`connect failed with ${config.apiKey}`)));
    const netErr = await client(down).parse(Answer, "s", content).catch((e: Error) => e);
    expect((netErr as Error).message).not.toContain(config.apiKey!);
  });

  it("fails on truncated or empty replies instead of guessing", async () => {
    await expect(client(fakeFetch(reply('{"answer":"B"', "length"))).parse(Answer, "s", content)).rejects.toThrow(/truncated/);
    await expect(client(fakeFetch(reply("   "))).parse(Answer, "s", content)).rejects.toThrow(/empty/);
  });

  it("describes the endpoint without leaking the key", () => {
    const description = client(fakeFetch()).description;
    expect(description).toBe("test-vl @ llm.test");
    expect(description).not.toContain("secret-key");
  });
});
