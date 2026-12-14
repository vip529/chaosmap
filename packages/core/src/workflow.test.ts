import { expect, it } from "vitest";
import { buildMapPrompt } from "./mapper";
import { buildSimulatePrompt, draftRegressionTest } from "./simulator";
import type { PackResult } from "./packer";
import type { ChaosMap, SimulationResult } from "./schemas";
import { SavantClient } from "./savant";
import { vi } from "vitest";

const pack: PackResult = {
  repo: "repo", commitSha: "abc", files: [], skipped: [], totalBytes: 0, totalLines: 3,
  maxTokens: null, estTokens: 0, truncated: false, cached: false,
  text: '=== FILE: a.ts (L1-L2) ===\n1: import { b } from "./b";\n2: b();\n\n=== FILE: b.ts (L1-L1) ===\n1: export function b() {}',
};
const trigger = { kind: "fault" as const, input: "provider unavailable" };

it("feeds the same static index to mapping and tracing and separates test generation", () => {
  const graph: ChaosMap = { version: 1, generatedAt: new Date().toISOString(), model: "test",
    repo: { name: "repo", commitSha: "abc", root: "." }, nodes: [], edges: [] };
  const trace = buildSimulatePrompt(pack, graph, trigger)[1]?.content;
  for (const prompt of [trace, buildMapPrompt(pack, 10)[1]?.content]) {
    expect(prompt).toContain("call>1@2");
    expect(prompt).toContain("b@1");
  }
  expect(trace).not.toContain("regressionTest");
  expect(trace).toContain("retries");
});

it("rejects a draft outside the traced range and leaves the original trace alone", async () => {
  const client = new SavantClient({ apiKey: "fake" });
  const simulation: SimulationResult = { version: 1, chaosmapCommit: "abc", trigger,
    hops: [{hop:1, nodeId:"a", severity:"HARD_CRASH", mechanism:"call fails", ref:{file:"a.ts",startLine:2,endLine:2}}] };
  vi.spyOn(client,"complete").mockResolvedValue({
    content: JSON.stringify({filename:"a.chaosmap.test.ts",framework:"vitest",code:"test()",expectedFailure:"fails",
      targetRef:{file:"b.ts",startLine:1,endLine:1}}),
    usage: {promptTokens:1,completionTokens:1,totalTokens:2}, model:"test",
  } as Awaited<ReturnType<typeof client.complete>>);
  await expect(draftRegressionTest(".",pack,simulation,client)).rejects.toThrow("outside the trace");
  expect(simulation.regressionTest).toBeUndefined();
});

it("rejects corrupt saved traces before reading source", async () => {
  const { validateTrace } = await import("./simulator");
  const chaosmap: ChaosMap = { version: 1, generatedAt: new Date().toISOString(), model: "test",
    repo: { name: "repo", commitSha: "abc", root: "." }, nodes: [], edges: [] };
  const result = await validateTrace({ root: ".", chaosmap, trigger }, "{");
  expect(result.simulation).toBeUndefined();
  expect(result.issues[0]).toContain("validation");
});
