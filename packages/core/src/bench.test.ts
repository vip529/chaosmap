import { describe, expect, it } from "vitest";
import { parsePackedSnapshot, runBench, type BenchExpectedFile } from "./bench";
import type { ChaosMap } from "./schemas";

const chaosmap: ChaosMap = {
  version: 1,
  repo: { name: "demo", commitSha: "abc", root: "." },
  generatedAt: "2026-01-01T00:00:00.000Z",
  model: "subq-savant-1.4",
  nodes: [
    { id: "api:a", type: "api_route", name: "a", ref: { file: "src/a.ts", startLine: 1, endLine: 1 } },
  ],
  edges: [],
};

const snapshot = [
  "=== FILE: src/a.ts (L1-L2) ===",
  "1: export const alpha = 1;",
  "2: export const beta = 2;",
  "",
  "=== FILE: src/b.ts (L1-L1) ===",
  "1: export const gamma = 3;",
].join("\n");

const expected: BenchExpectedFile = {
  schemaVersion: 1,
  repo: "demo",
  commitSha: "abc",
  provenance: { method: "test", reviewed: false, note: "test" },
  scenarios: [
    {
      id: "s1",
      trigger: "s1",
      query: "alpha beta",
      expected: [{ file: "src/a.ts", startLine: 1, endLine: 2, reason: "alpha lives here" }],
    },
    {
      id: "s2",
      trigger: "s2",
      query: "gamma",
      expected: [{ file: "src/b.ts", startLine: 1, endLine: 1, reason: "gamma lives here" }],
    },
  ],
};

describe("runBench", () => {
  it("scores retrieval and reasoning separately without a savantRecall field", () => {
    const result = runBench({
      chaosmap,
      snapshot,
      expected,
      modelCitedByScenario: { s1: ["src/a.ts"] },
      topK: 5,
    });
    expect(result.version).toBe(2);
    expect(result.scenarios[0]?.retrievalRecall).toBe(1);
    expect(result.scenarios[0]?.reasoningRecall).toBe(1);
    expect(result.scenarios[0]?.modelStatus).toBe("measured");
    expect(result.scenarios[1]?.reasoningRecall).toBeNull();
    expect(result.scenarios[1]?.modelStatus).toBe("pending");
    expect(result.summary.measuredScenarios).toBe(1);
    expect(JSON.stringify(result)).not.toContain("savantRecall");
  });

  it("reports retrieval misses independently of the model", () => {
    const missExpected: BenchExpectedFile = {
      ...expected,
      scenarios: [
        {
          id: "s1",
          trigger: "s1",
          query: "alpha beta",
          expected: [{ file: "src/a.ts", startLine: 1, endLine: 2, reason: "alpha lives here" }],
        },
        {
          id: "s2",
          trigger: "s2",
          query: "beta",
          expected: [{ file: "src/b.ts", startLine: 1, endLine: 1, reason: "gamma lives here" }],
        },
      ],
    };
    const result = runBench({
      chaosmap,
      snapshot,
      expected: missExpected,
      modelCitedByScenario: { s2: ["src/b.ts"] },
      topK: 1,
    });
    expect(result.scenarios[0]?.retrievalRecall).toBe(1);
    expect(result.scenarios[1]?.retrievalRecall).toBe(0);
    expect(result.scenarios[1]?.reasoningRecall).toBe(1);
  });

  it("rejects expectations for another commit", () => {
    expect(() =>
      runBench({ chaosmap, snapshot, expected: { ...expected, commitSha: "other" } }),
    ).toThrow(/different commit/);
  });
});

describe("parsePackedSnapshot", () => {
  it("splits files and strips line numbers", () => {
    const sections = parsePackedSnapshot(snapshot);
    expect(sections.map((section) => section.file)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(sections[0]?.text).toContain("export const alpha");
  });
});
