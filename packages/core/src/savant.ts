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

class RetryableError extends Error {}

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

  constructor(config: SavantConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.model = config.model ?? DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? 600_000;
    this.maxRetries = config.maxRetries ?? 3;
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
      } catch (error) {
        lastError = error;
        const retryable = error instanceof RetryableError || error instanceof TypeError;
        if (!retryable || attempt === this.maxRetries) {
          throw error instanceof Error && error.cause
            ? new Error(`${error.message} (${String(error.cause)})`)
            : error;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500 * 2 ** attempt));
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

    if (response.status === 429 || response.status >= 500) {
      throw new RetryableError(`Savant API error ${response.status}: ${await response.text()}`);
    }
    if (!response.ok) {
      throw new Error(`Savant API error ${response.status}: ${await response.text()}`);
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
      throw new Error(`Savant JSON failed schema validation:\n${JSON.stringify(result.error.issues, null, 2)}`);
    }
    return { data: result.data, response };
  }
}
