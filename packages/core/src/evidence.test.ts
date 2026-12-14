import { describe, expect, it } from "vitest";
import { connectedTransitions, evidenceForHops } from "./evidence";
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
  edges: [{ id: "e1", from: "a", to: "b", kind: "publishes", ref: { file: "a.ts", startLine: 1, endLine: 2 } }],
};

const hop = (n: number, nodeId: string): CascadeHop => ({
  hop: n,
  nodeId,
  severity: "SILENT_CORRUPTION",
  mechanism: `mechanism ${n}`,
  ref: { file: `${nodeId}.ts`, startLine: 1, endLine: 2 },
});

describe("connectedTransitions", () => {
  it("accepts the first step and requires directed edges afterwards", () => {
    expect(connectedTransitions(chaosmap, [hop(1, "a"), hop(2, "b"), hop(3, "c")])).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("evidenceForHops", () => {
  const hops = [hop(1, "a"), hop(2, "b"), hop(3, "c")];

  it("marks unconnected jumps as predicted", () => {
    const evidence = evidenceForHops(chaosmap, hops, { citationsVerified: true });
    expect(evidence.map((item) => item.state)).toEqual([
      "source_supported",
      "source_supported",
      "predicted",
    ]);
    expect(evidence[2]?.reasons.join(" ")).toContain("no directed graph edge");
  });

  it("does not claim source support when citations are unverified", () => {
    const evidence = evidenceForHops(chaosmap, hops, { citationsVerified: false });
    expect(evidence.every((item) => item.state === "predicted")).toBe(true);
  });

  it("marks only an executed test as experimentally verified", () => {
    const evidence = evidenceForHops(chaosmap, hops, {
      citationsVerified: true,
      verifiedTestHops: [2],
    });
    expect(evidence[1]?.state).toBe("experimentally_verified");
    expect(evidence[0]?.state).toBe("source_supported");
    expect(evidence[2]?.state).toBe("predicted");
  });
});
