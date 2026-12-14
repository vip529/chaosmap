import type { ZodType } from "zod";
import { z } from "zod";

export const DEFAULT_BASE_URL = "https://api.subq.ai/v1";
export const DEFAULT_MODEL = "subq-savant-1.4";

export interface SavantConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface SavantUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface SavantResponse {
  content: string;
  model: string;
  usage: SavantUsage;
}

export interface CompletionOptions {
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export type SavantErrorKind =
  | "auth"
  | "billing"
  | "rate_limit"
  | "timeout"
  | "downtime"
  | "network"
  | "unknown";

export class SavantApiError extends Error {
  readonly kind: SavantErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;

  constructor(
    kind: SavantErrorKind,
    message: string,
    options: { status?: number; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "SavantApiError";
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }

  get retryable(): boolean {
    return (
      this.kind === "rate_limit" ||
      this.kind === "downtime" ||
      this.kind === "timeout" ||
      this.kind === "network"
    );
  }
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function classifySavantError(
  status: number,
  body: string,
  retryAfter: string | null,
): SavantApiError {
  const after = retryAfterMs(retryAfter);
  if (status === 401 || status === 403) {
    return new SavantApiError(
      "auth",
      `Savant rejected the API key (${status}). Check SUBQ_API_KEY in .env.`,
      { status },
    );
  }
  if (status === 402) {
    return new SavantApiError(
      "billing",
      `Savant reported a billing or credit problem (${status}). Check the SubQ plan or credits. This run stopped.`,
      { status },
    );
  }
  if (status === 429) {
    return new SavantApiError("rate_limit", "Savant is rate limiting this key (429). Backing off and retrying.", {
      status,
      ...(after === undefined ? {} : { retryAfterMs: after }),
    });
  }
  if (status === 408 || status === 504) {
    return new SavantApiError("timeout", `Savant timed out (${status}). Retrying.`, { status });
  }
  if (status >= 500) {
    return new SavantApiError("downtime", `Savant is unavailable (${status}). Retrying with backoff.`, {
      status,
    });
  }
  return new SavantApiError("unknown", `Savant API error ${status}: ${body.slice(0, 200)}`, { status });
}

function normalizeError(error: unknown): unknown {
  if (error instanceof SavantApiError) return error;
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return new SavantApiError(
        "timeout",
        "Savant did not answer before the timeout. Retrying may repeat work.",
        { cause: error },
      );
    }
    if (error instanceof TypeError) {
      return new SavantApiError("network", "Could not reach Savant. Check the connection and retry.", {
        cause: error,
      });
    }
  }
  return error;
}

const UsageSchema = z.object({
  prompt_tokens: z.number(),
  completion_tokens: z.number(),
  total_tokens: z.number(),
});

const ApiResponseSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable(),
        }),
      }),
    )
    .min(1),
  usage: UsageSchema.optional(),
});

const StreamChunkSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullable().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usage: UsageSchema.optional(),
});

export function savantConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SavantConfig {
  const apiKey = env.SUBQ_API_KEY;
  if (!apiKey) {
    throw new Error("SUBQ_API_KEY is not set. Add it to .env.");
  }
  return {
    apiKey,
    baseUrl: env.SUBQ_BASE_URL ?? DEFAULT_BASE_URL,
    model: env.SUBQ_MODEL ?? DEFAULT_MODEL,
  };
}

export function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ?? trimmed;
}

function toUsage(raw: z.infer<typeof UsageSchema> | undefined): SavantUsage {
  return {
    promptTokens: raw?.prompt_tokens ?? 0,
    completionTokens: raw?.completion_tokens ?? 0,
    totalTokens: raw?.total_tokens ?? 0,
  };
}

export class SavantClient {
  readonly model: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;

  constructor(config: SavantConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.model = config.model ?? DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? 600_000;
    this.maxRetries = config.maxRetries ?? 3;
    this.retryBaseMs = config.retryBaseMs ?? 1500;
  }

  async complete(messages: ChatMessage[], options: CompletionOptions = {}): Promise<SavantResponse> {
    const body = {
      model: this.model,
      messages,
      temperature: options.temperature ?? 1,
      stream: true,
      ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
    };

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.request(body, options);
      } catch (rawError) {
        const error = normalizeError(rawError);
        lastError = error;
        const retryable = error instanceof SavantApiError && error.retryable;
        if (!retryable || attempt === this.maxRetries) throw error;
        const delay =
          (error instanceof SavantApiError ? error.retryAfterMs : undefined) ??
          this.retryBaseMs * 2 ** attempt;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw lastError;
  }

  private async request(body: object, options: CompletionOptions): Promise<SavantResponse> {
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: options.signal ?? AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      throw classifySavantError(
        response.status,
        await response.text(),
        response.headers.get("retry-after"),
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream") && response.body) {
      return this.readStream(response.body);
    }

    const parsed = ApiResponseSchema.parse(await response.json());
    return {
      content: parsed.choices[0]?.message.content ?? "",
      model: parsed.model,
      usage: toUsage(parsed.usage),
    };
  }

  private async readStream(body: ReadableStream<Uint8Array>): Promise<SavantResponse> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let model = this.model;
    let usage: SavantUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index = buffer.indexOf("\n");
        while (index !== -1) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          index = buffer.indexOf("\n");
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "" || data === "[DONE]") continue;
          let json: unknown;
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          const chunk = StreamChunkSchema.safeParse(json);
          if (!chunk.success) continue;
          content += chunk.data.choices?.[0]?.delta?.content ?? "";
          if (chunk.data.model) model = chunk.data.model;
          if (chunk.data.usage) usage = toUsage(chunk.data.usage);
        }
      }
    } finally {
      reader.releaseLock();
    }

    return { content, model, usage };
  }

  async completeJson<T>(
    messages: ChatMessage[],
    schema: ZodType<T>,
    options: CompletionOptions = {},
  ): Promise<{ data: T; response: SavantResponse }> {
    const response = await this.complete(messages, options);
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripCodeFences(response.content));
    } catch {
      throw new Error(`Savant did not return valid JSON:\n${response.content.slice(0, 2000)}`);
    }
    const result = schema.safeParse(parsed);
    if (!result.success) {
      throw new Error(
        `Savant JSON failed schema validation:\n${JSON.stringify(result.error.issues, null, 2)}`,
      );
    }
    return { data: result.data, response };
  }
}
