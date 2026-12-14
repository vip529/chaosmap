import { afterEach, describe, expect, it, vi } from "vitest";
import { classifySavantError, SavantClient } from "./savant";

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const okBody = {
  model: "subq-savant-1.4",
  choices: [{ message: { content: "hello" } }],
  usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
};

describe("classifySavantError", () => {
  it("never infers a zero balance from 429", () => {
    const error = classifySavantError(429, "", null);
    expect(error.kind).toBe("rate_limit");
    expect(error.message.toLowerCase()).not.toContain("balance");
    expect(error.message.toLowerCase()).not.toContain("credit");
  });

  it("reports billing separately from rate limits", () => {
    const error = classifySavantError(402, "payment required", null);
    expect(error.kind).toBe("billing");
    expect(error.message).toContain("billing");
  });

  it("classifies auth, timeout and downtime", () => {
    expect(classifySavantError(401, "", null).kind).toBe("auth");
    expect(classifySavantError(403, "", null).kind).toBe("auth");
    expect(classifySavantError(504, "", null).kind).toBe("timeout");
    expect(classifySavantError(503, "", null).kind).toBe("downtime");
  });

  it("parses retry-after in seconds", () => {
    expect(classifySavantError(429, "", "7").retryAfterMs).toBe(7000);
  });
});

describe("SavantClient error handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const client = () => new SavantClient({ apiKey: "test", maxRetries: 2, retryBaseMs: 1 });

  it("stops on billing errors without retrying", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(402, { error: "payment required" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client().complete([{ role: "user", content: "hi" }])).rejects.toMatchObject({
      kind: "billing",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops on auth errors without retrying", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(401, {}));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client().complete([{ role: "user", content: "hi" }])).rejects.toMatchObject({
      kind: "auth",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries rate limits and succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, {}, { "retry-after": "0" }))
      .mockResolvedValueOnce(jsonResponse(200, okBody));
    vi.stubGlobal("fetch", fetchMock);
    const response = await client().complete([{ role: "user", content: "hi" }]);
    expect(response.content).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries downtime then reports it", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(503, {}));
    vi.stubGlobal("fetch", fetchMock);
    await expect(client().complete([{ role: "user", content: "hi" }])).rejects.toMatchObject({
      kind: "downtime",
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("classifies a timeout", async () => {
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw timeout;
      }),
    );
    const c = new SavantClient({ apiKey: "test", maxRetries: 0, retryBaseMs: 1 });
    await expect(c.complete([{ role: "user", content: "hi" }])).rejects.toMatchObject({
      kind: "timeout",
    });
  });
});
