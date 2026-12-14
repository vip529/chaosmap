import { describe, expect, it } from "vitest";
import { predecessorsOf, siblingGroups, validateCascade } from "./cascade";
import type { CascadeHop } from "./schemas";

function hop(n: number, predecessors?: number[]): CascadeHop {
  return {
    hop: n,
    nodeId: `node-${n}`,
    severity: "SILENT_CORRUPTION",
    mechanism: `mechanism ${n}`,
    ref: { file: `file-${n}.ts`, startLine: 1, endLine: 2 },
    ...(predecessors ? { predecessors } : {}),
  };
}

describe("cascade structure", () => {
  it("treats cache cleanup and analytics as siblings after a bulk delete timeout", () => {
    const hops = [hop(1), hop(2, [1]), hop(3, [2]), hop(4, [2])];
    expect(predecessorsOf(hops)[3]).toEqual([2]);
    expect(predecessorsOf(hops)[3]).not.toContain(3);
    expect(siblingGroups(hops)).toEqual([{ common: [2], hops: [3, 4] }]);
    expect(validateCascade(hops)).toEqual([]);
  });

  it("falls back to the previous hop for legacy linear cascades", () => {
    expect(predecessorsOf([hop(1), hop(2), hop(3)])).toEqual([[], [1], [2]]);
  });

  it("detects cycles and unknown predecessors", () => {
    const cyclic = [hop(1), hop(2, [3]), hop(3, [2])];
    expect(validateCascade(cyclic).map((issue) => issue.kind)).toContain("cycle");
    const unknown = [hop(1), hop(2, [9])];
    expect(validateCascade(unknown).map((issue) => issue.kind)).toContain("unknown-predecessor");
  });

  it("detects self references and duplicate hop numbers", () => {
    const invalid = [hop(1), hop(2, [2]), hop(2)];
    const kinds = validateCascade(invalid).map((issue) => issue.kind);
    expect(kinds).toContain("self-reference");
    expect(kinds).toContain("duplicate-hop");
  });
});

it("rejects a future or terminal predecessor", () => {
  const result = validateCascade([hop(1, [2]), { ...hop(2), terminal: true }, hop(3)]);
  expect(result.map(issue => issue.kind)).toEqual(expect.arrayContaining(["out-of-order", "terminal-parent"]));
});
