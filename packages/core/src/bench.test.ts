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

describe("causal support and guards", () => {
  const scenario = expected.scenarios[0]!;

  it("scores causal support from directed graph edges", () => {
    const withGuards: BenchExpectedFile = {
      ...expected,
      scenarios: [
        {
          ...scenario,
          guards: [{ file: "src/a.ts", startLine: 1, endLine: 2, reason: "guard lives here" }],
        },
      ],
    };
    const input = {
      chaosmap,
      snapshot,
      expected: withGuards,
      modelRefsByScenario: { s1: [{ file: "src/a.ts", startLine: 1, endLine: 2 }] },
      modelNodeIdsByScenario: { s1: ["api:a", "api:a"] },
      testStatusByScenario: { s1: "verified" as const },
      topK: 5,
    };
    const unsupported = runBench(input);
    expect(unsupported.scenarios[0]?.causalSupport).toBe(0);
    expect(unsupported.scenarios[0]?.guardReach).toBe(1);
    expect(unsupported.scenarios[0]?.testVerification).toBe("verified");
    expect(unsupported.scenarios[0]?.reasoningLineRecall).toBe(1);

    const supported = runBench({
      ...input,
      chaosmap: {
        ...chaosmap,
        edges: [
          {
            id: "e1",
            from: "api:a",
            to: "api:a",
            kind: "calls",
            ref: { file: "src/a.ts", startLine: 1, endLine: 2 },
          },
        ],
      },
    });
    expect(supported.scenarios[0]?.causalSupport).toBe(1);
  });
});

describe("scoped simulations", () => {
  it("sends the same brief to search and simulation without a worked answer", async () => {
    const { buildSimulatePrompt, startIssue } = await import("./simulator");
    const { scenarioForSimulation } = await import("./bench");
    const scenario = { id: "event", startNode: "api:a", trigger: "Outbound event retried",
      expected: [{ file: "hidden.ts", startLine: 1, endLine: 1, reason: "private rubric" }] };
    const suite = { ...expected, scenarios: [scenario] };
    const { scenarios } = runBench({ chaosmap, snapshot, expected: suite });
    const trigger = { kind: "fault" as const, input: scenario.trigger, startNode: scenario.startNode };
    const messages = buildSimulatePrompt({ text: snapshot, repo: "demo", commitSha: "abc",
      files: [], skipped: [], totalBytes: 0, totalLines: 3, maxTokens: null,
      truncated: false, estTokens: 0, cached: true }, chaosmap, trigger);
    const prompt = messages.map(m => m.content).join("\n");
    expect(prompt).toContain(scenarios[0]!.query);
    expect(prompt).toContain("Start at api:a.");
    expect(prompt).toContain("inspect the caller's guard");
    expect(prompt).not.toMatch(/stripe|hidden.ts|private rubric/i);
    expect(startIssue("api:a", "api:b")).toMatch(/first hop/);
    expect(startIssue("api:a", "api:a")).toBeUndefined();
    const simulation = { version: 1 as const, chaosmapCommit: "abc", trigger,
      hops: [{hop: 1, nodeId: "api:a", ref: chaosmap.nodes[0]!.ref,
        severity: "HARD_CRASH" as const, mechanism: "test"}] };
    expect(scenarioForSimulation(suite, simulation)).toEqual(scenario);
    expect(() => scenarioForSimulation(suite, {...simulation, chaosmapCommit:"stale"})).toThrow();
    expect(() => scenarioForSimulation(suite, {...simulation, trigger:{kind:"fault", input:"event"}})).toThrow();
    expect(() => scenarioForSimulation(suite, {...simulation, hops:[]})).toThrow();
  });
});

it("separates matching a file from citing the expected lines", () => {
  const result = runBench({ chaosmap, snapshot, expected,
    modelRefsByScenario: { s1: [{file:"src/a.ts", startLine: 20, endLine: 22}] } });
  expect(result.scenarios[0]?.expected[0]).toMatchObject({
    modelCited: true, modelLineOverlap: false, ragLineOverlap: true,
  });
  expect(result.scenarios[1]?.expected[0]?.modelLineOverlap).toBeNull();
});

it("scores every incoming edge without inventing links between siblings", () => {
  const graph = { ...chaosmap, edges: ["b", "c"].map(to => ({
    id: to, from: "a", to, kind: "calls" as const, ref: { file: "src/a.ts", startLine: 1, endLine: 1 },
  })) };
  const row = runBench({ chaosmap: graph, snapshot, expected,
    modelHopsByScenario: { s1: [
      { hop: 1, nodeId: "a" }, { hop: 2, nodeId: "b" },
      { hop: 3, nodeId: "c", predecessors: [1] },
    ] },
  }).scenarios[0];
  expect(row?.causalSupport).toBe(1);
});

it("distinguishes a reverse dependency from a missing transition", () => {
  const graph = { ...chaosmap, edges: [{ id: "edge", from: "caller", to: "cache", kind: "writes" as const,
    ref: { file: "src/a.ts", startLine: 1, endLine: 1 } }] };
  const row = runBench({ chaosmap: graph, snapshot, expected,
    modelNodeIdsByScenario: { s1: ["cache", "caller", "unrelated"] } }).scenarios[0];
  expect(row?.transitionCounts).toEqual({ forward: 0, reverseOnly: 1, unmapped: 1 });
  expect(row?.causalSupport).toBe(0);
});
