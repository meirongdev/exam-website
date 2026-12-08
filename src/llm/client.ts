import { z } from "zod";
import { JSON_OUTPUT_INSTRUCTION } from "./json-output";

/**
 * The only place the app talks to a model (the ingest pipeline and the writing pre-marking). It speaks the
 * OpenAI-compatible Chat Completions protocol, which self-hosted servers
 * (vLLM, llama.cpp, LM Studio, Ollama, LiteLLM …) all provide, so no vendor SDK
 * is needed and the endpoint and model come from the environment:
 *
 *   LLM_BASE_URL     e.g. http://localhost:8000/v1   (required)
 *   LLM_MODEL        a vision-capable model name      (required)
 *   LLM_API_KEY      sent as a Bearer token           (optional)
 *   LLM_TIMEOUT_MS   per request, default 600000
 *   LLM_MAX_TOKENS   output limit, default 16000
 *
 * Replies are never trusted: they must parse as JSON and pass the caller's Zod
 * schema. A failed reply is sent back to the model once with the validation
 * errors; after that the call throws.
 */

export type LlmPart = { type: "text"; text: string } | { type: "image"; mediaType: "image/png"; base64: string };

/** Per-call overrides of the configured limits, and the reasoning setting some servers accept. */
export interface LlmCallOptions {
  /** Sent as `reasoning_effort`. "none" switches thinking off on servers that support it. */
  reasoningEffort?: "none" | "low" | "medium" | "high";
  timeoutMs?: number;
  maxTokens?: number;
}

export interface LlmClient {
  /** Human-readable "model @ host", for progress output. */
  readonly description: string;
  /** The model name, as configured. */
  readonly model: string;
  parse<T extends z.ZodType>(schema: T, system: string, content: LlmPart[], options?: LlmCallOptions): Promise<z.infer<T>>;
}

export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string | null;
  timeoutMs: number;
  maxTokens: number;
}

export function llmConfigFromEnv(env: Record<string, string | undefined> = process.env): LlmConfig {
  const baseUrl = env.LLM_BASE_URL?.trim().replace(/\/+$/, "");
  const model = env.LLM_MODEL?.trim();
  if (!baseUrl || !model) {
    throw new Error("LLM_BASE_URL and LLM_MODEL must be set (an OpenAI-compatible endpoint such as http://localhost:8000/v1, and its vision model name)");
  }
  const positiveInt = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer, got "${raw}"`);
    return n;
  };
  return {
    baseUrl,
    model,
    apiKey: env.LLM_API_KEY?.trim() || null,
    timeoutMs: positiveInt("LLM_TIMEOUT_MS", 600_000),
    maxTokens: positiveInt("LLM_MAX_TOKENS", 16_000),
  };
}

// ---------------------------------------------------------------------------
// Reply parsing
// ---------------------------------------------------------------------------

/** Pulls the JSON object out of a reply that may carry reasoning tags or a code fence. */
export function extractJson(text: string): unknown {
  let s = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenced) s = fenced[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("the reply contains no JSON object");
    return JSON.parse(s.slice(start, end + 1));
  }
}

function describeIssues(issues: z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 10)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");
}

/** JSON Schema for a Zod schema, without the `$schema` URL some servers reject. */
function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  delete jsonSchema.$schema;
  return jsonSchema;
}

function jsonOutputInstruction(schema: z.ZodType): string {
  return JSON_OUTPUT_INSTRUCTION.replace("{{schema}}", JSON.stringify(jsonSchemaOf(schema)));
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

type ChatMessage = { role: "system" | "user" | "assistant"; content: string | unknown[] };

interface Deps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  retryDelayMs?: number;
}

const TRANSIENT_STATUS = new Set([429, 502, 503, 504]);
const REQUEST_ATTEMPTS = 3;
const REPAIR_ATTEMPTS = 2;

export function createLlmClient(config: LlmConfig, deps: Deps = {}): LlmClient {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retryDelayMs = deps.retryDelayMs ?? 2000;
  // Some servers reject response_format; once one does, stop sending it.
  let sendResponseFormat = true;
  // Gateways sometimes echo a rejected key in their error body; never let it reach logs.
  const redact = (text: string) => (config.apiKey ? text.split(config.apiKey).join("[redacted]") : text);

  async function complete(messages: ChatMessage[], schema: z.ZodType, options: LlmCallOptions): Promise<string> {
    for (let attempt = 1; ; attempt++) {
      const body: Record<string, unknown> = {
        model: config.model,
        temperature: 0,
        max_tokens: options.maxTokens ?? config.maxTokens,
        messages,
      };
      if (options.reasoningEffort) body.reasoning_effort = options.reasoningEffort;
      if (sendResponseFormat) {
        body.response_format = { type: "json_schema", json_schema: { name: "result", schema: jsonSchemaOf(schema) } };
      }

      let res: Response;
      try {
        res = await doFetch(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}) },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(options.timeoutMs ?? config.timeoutMs),
        });
      } catch (e) {
        if (attempt < REQUEST_ATTEMPTS) {
          await sleep(retryDelayMs * attempt);
          continue;
        }
        throw new Error(redact(`LLM request failed: ${e instanceof Error ? e.message : String(e)}`));
      }

      if (!res.ok) {
        const detail = (await res.text()).slice(0, 500);
        if (sendResponseFormat && (res.status === 400 || res.status === 422) && /response_format|json_schema/i.test(detail)) {
          sendResponseFormat = false;
          continue;
        }
        if (TRANSIENT_STATUS.has(res.status) && attempt < REQUEST_ATTEMPTS) {
          await sleep(retryDelayMs * attempt);
          continue;
        }
        throw new Error(redact(`LLM request failed: HTTP ${res.status} ${detail}`));
      }

      const data = (await res.json()) as {
        choices?: { message?: { content?: string | { type: string; text?: string }[] | null }; finish_reason?: string }[];
      };
      const choice = data.choices?.[0];
      if (!choice) throw new Error("LLM reply has no choices");
      if (choice.finish_reason === "length") throw new Error("output truncated (max_tokens)");
      const content = choice.message?.content;
      const text = Array.isArray(content) ? content.map((p) => p.text ?? "").join("") : (content ?? "");
      if (!text.trim()) throw new Error("LLM reply is empty");
      return text;
    }
  }

  return {
    description: `${config.model} @ ${new URL(config.baseUrl).host}`,
    model: config.model,

    async parse<T extends z.ZodType>(schema: T, system: string, content: LlmPart[], options: LlmCallOptions = {}): Promise<z.infer<T>> {
      const messages: ChatMessage[] = [
        { role: "system", content: `${system}\n\n${jsonOutputInstruction(schema)}` },
        {
          role: "user",
          content: content.map((p) =>
            p.type === "text"
              ? { type: "text", text: p.text }
              : { type: "image_url", image_url: { url: `data:${p.mediaType};base64,${p.base64}` } },
          ),
        },
      ];

      let problem = "";
      for (let attempt = 1; attempt <= REPAIR_ATTEMPTS; attempt++) {
        const reply = await complete(messages, schema, options);
        let issues: string;
        try {
          const parsed = schema.safeParse(extractJson(reply));
          if (parsed.success) return parsed.data;
          issues = describeIssues(parsed.error.issues);
        } catch (e) {
          issues = e instanceof Error ? e.message : String(e);
        }
        problem = issues;
        messages.push(
          { role: "assistant", content: reply },
          { role: "user", content: `That reply is not valid:\n${issues}\n\nReply again with only the corrected JSON object.` },
        );
      }
      throw new Error(`model output did not match the schema after ${REPAIR_ATTEMPTS} attempts:\n${problem}`);
    },
  };
}

export function createLlmClientFromEnv(env: Record<string, string | undefined> = process.env): LlmClient {
  return createLlmClient(llmConfigFromEnv(env));
}
