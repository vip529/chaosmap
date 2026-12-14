import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assessTransitions, evidenceForHops } from "./evidence";
import type { CascadeHop, ChaosMap } from "./schemas";

const roots: string[] = [];

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "chaosmap-evidence-"));
  roots.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "a.ts"), 'import { b } from "./b";\nexport const a = b;\n');
  await writeFile(join(root, "src", "b.ts"), "export const b = 1;\n");
  await writeFile(join(root, "src", "c.ts"), "export const c = 2;\n");
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const chaosmap: ChaosMap = {
  version: 1,
  repo: { name: "demo", commitSha: "abc", root: "." },
  generatedAt: "2026-01-01T00:00:00.000Z",
  model: "subq-savant-1.4",
  nodes: [
    { id: "a", type: "queue", name: "a", ref: { file: "src/a.ts", startLine: 1, endLine: 2 } },
    { id: "b", type: "api_route", name: "b", ref: { file: "src/b.ts", startLine: 1, endLine: 1 } },
    { id: "c", type: "table", name: "c", ref: { file: "src/c.ts", startLine: 1, endLine: 1 } },
  ],
  edges: [
    { id: "e1", from: "a", to: "b", kind: "calls", ref: { file: "src/a.ts", startLine: 1, endLine: 2 } },
  ],
};

function hop(n: number, nodeId: string): CascadeHop {
  return {
    hop: n,
    nodeId,
    severity: "SILENT_CORRUPTION",
    mechanism: `mechanism ${n}`,
    ref: { file: `src/${nodeId}.ts`, startLine: 1, endLine: 2 },
  };
}

describe("assessTransitions", () => {
  it("separates a map edge from an independent import link", async () => {
    const root = await makeRepo();
    const [aToB, bToC] = await assessTransitions(root, chaosmap, [hop(1, "a"), hop(2, "b"), hop(3, "c")]);
    expect(aToB?.mapEdge).toBe("forward");
    expect(aToB?.importLink).toBe("forward");
    expect(bToC?.mapEdge).toBe("none");
    expect(bToC?.reasons.join(" ")).toContain("unknown, not a contradiction");
    expect(bToC?.importLink).toBe("none");
  });

  it("reports reverse-only edges as unconfirmed direction", async () => {
    const root = await makeRepo();
    const reverse: ChaosMap = {
      ...chaosmap,
      edges: [
        { id: "e1", from: "b", to: "a", kind: "calls", ref: { file: "src/b.ts", startLine: 1, endLine: 1 } },
      ],
    };
    const [transition] = await assessTransitions(root, reverse, [hop(1, "a"), hop(2, "b")]);
    expect(transition?.mapEdge).toBe("reverse-only");
    expect(transition?.reasons.join(" ")).toContain("direction is unconfirmed");
  });
});

describe("evidenceForHops", () => {
  it("never awards source support to the first hop", async () => {
    const root = await makeRepo();
    const evidence = await evidenceForHops(root, chaosmap, [hop(1, "a")], {
      citationsVerified: true,
    });
    expect(evidence[0]?.state).toBe("predicted");
    expect(evidence[0]?.reasons.join(" ")).toContain("no upstream transition");
  });

  it("does not award support for a map edge alone", async () => {
    const root = await makeRepo();
    const edgeOnly: ChaosMap = {
      ...chaosmap,
      edges: [
        { id: "e1", from: "b", to: "c", kind: "calls", ref: { file: "src/b.ts", startLine: 1, endLine: 1 } },
      ],
    };
    const evidence = await evidenceForHops(root, edgeOnly, [hop(1, "b"), hop(2, "c")], {
      citationsVerified: true,
    });
    expect(evidence[1]?.state).toBe("predicted");
  });

  it("awards support only for an independent import link", async () => {
    const root = await makeRepo();
    const evidence = await evidenceForHops(root, chaosmap, [hop(1, "a"), hop(2, "b")], {
      citationsVerified: true,
    });
    expect(evidence[1]?.state).toBe("source_supported");
  });

  it("does not claim support when citations are unverified", async () => {
    const root = await makeRepo();
    const evidence = await evidenceForHops(root, chaosmap, [hop(1, "a"), hop(2, "b")], {
      citationsVerified: false,
    });
    expect(evidence[1]?.state).toBe("predicted");
  });

  it("marks only an executed test as experimentally verified", async () => {
    const root = await makeRepo();
    const evidence = await evidenceForHops(root, chaosmap, [hop(1, "a"), hop(2, "b")], {
      citationsVerified: true,
      verifiedTestHops: [2],
    });
    expect(evidence[1]?.state).toBe("experimentally_verified");
  });
});

it("keeps joins predicted when only one parent imports the target", async () => {
  const root = await makeRepo();
  const result = await evidenceForHops(root, chaosmap,
    [hop(1, "a"), hop(2, "c"), { ...hop(3, "b"), predecessors: [1, 2] }],
    { citationsVerified: true });
  expect(result[2]?.state).toBe("predicted");
});
