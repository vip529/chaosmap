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
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      total_tokens: z.number(),
    })
    .optional(),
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

function stripCodeFences(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ?? trimmed;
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
      temperature: options.temperature ?? 0,
      ...(options.maxTokens === undefined ? {} : { max_tokens: options.maxTokens }),
    };

    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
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

        const parsed = ApiResponseSchema.parse(await response.json());
        const first = parsed.choices[0];
        return {
          content: first?.message.content ?? "",
          model: parsed.model,
          usage: {
            promptTokens: parsed.usage?.prompt_tokens ?? 0,
            completionTokens: parsed.usage?.completion_tokens ?? 0,
            totalTokens: parsed.usage?.total_tokens ?? 0,
          },
        };
      } catch (error) {
        lastError = error;
        const retryable = error instanceof RetryableError || !(error instanceof Error);
        if (!retryable || attempt === this.maxRetries) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      }
    }
    throw lastError;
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
