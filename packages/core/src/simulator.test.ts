import { describe, expect, it } from "vitest";
import { causalWarningsFor } from "./simulator";
import type { CascadeHop, ChaosMap } from "./schemas";

const chaosmap: ChaosMap = {
  version: 1,
  repo: { name: "demo", commitSha: "abc", root: "." },
  generatedAt: "2026-01-01T00:00:00.000Z",
  model: "subq-savant-1.4",
  nodes: [
    { id: "a", type: "queue", name: "a", ref: { file: "a.ts", startLine: 1, endLine: 2 } },
    { id: "b", type: "api_route", name: "b", ref: { file: "b.ts", startLine: 1, endLine: 2 } },
    { id: "c", type: "table", name: "c", ref: { file: "c.ts", startLine: 1, endLine: 2 } },
  ],
  edges: [
    { id: "e1", from: "a", to: "b", kind: "publishes", ref: { file: "a.ts", startLine: 1, endLine: 2 } },
  ],
};

function hop(n: number, nodeId: string, extra: Partial<CascadeHop> = {}): CascadeHop {
  return {
    hop: n,
    nodeId,
    severity: "SILENT_CORRUPTION",
    mechanism: `mechanism ${n}`,
    ref: { file: `${nodeId}.ts`, startLine: 1, endLine: 2 },
    ...extra,
  };
}

describe("causalWarningsFor", () => {
  it("accepts a path that follows directed edges", () => {
    expect(causalWarningsFor(chaosmap, [hop(1, "a"), hop(2, "b")])).toEqual([]);
  });

  it("flags an unsupported causal jump", () => {
    const warnings = causalWarningsFor(chaosmap, [hop(1, "a"), hop(2, "b"), hop(3, "c")]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("unsupported causal jump from b (step 2) to c");
  });

  it("flags a success effect that describes a failure", () => {
    const warnings = causalWarningsFor(chaosmap, [
      hop(1, "a"),
      hop(2, "b", { effect: "success", mechanism: "the handler throws a 500" }),
    ]);
    expect(warnings.join(" ")).toContain('effect is "success"');
  });

  it("flags a recovery effect that describes a missing guard", () => {
    const warnings = causalWarningsFor(chaosmap, [
      hop(1, "a"),
      hop(2, "b", { effect: "recovery", mechanism: "there is no try/catch around the call" }),
    ]);
    expect(warnings.join(" ")).toContain('effect is "recovery"');
  });
});

it("allows a successful response to mention an asynchronous failure", () => {
  const warnings = causalWarningsFor(chaosmap, [hop(1,"a",{ effect:"success",
    mechanism:"Returns 200 despite a deferred cache failure." })]);
  expect(warnings).toEqual([]);
});
