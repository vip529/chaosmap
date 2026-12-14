import { describe, expect, it } from "vitest";
import { buildDependencyGraph } from "./dependencyGraph";

const files = [
  {
    path: "src/a.ts",
    content: 'import { b } from "./b";\nexport function alpha() {\n  return b();\n}\n',
  },
  {
    path: "src/b.ts",
    content: "export function b() {\n  return 1;\n}\n",
  },
];

describe("buildDependencyGraph", () => {
  it("keeps full detail with stable ids and source ranges", () => {
    const graph = buildDependencyGraph({ repoName: "demo", commitSha: "abc", files });
    expect(graph.nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["file:src/a.ts", "file:src/b.ts", "fn:src/a.ts#alpha", "fn:src/b.ts#b"]),
    );
    expect(graph.nodes.find((node) => node.id === "fn:src/a.ts#alpha")?.range).toEqual({
      file: "src/a.ts",
      startLine: 2,
      endLine: 4,
    });
    expect(graph.overview).toEqual({
      files: 2,
      functions: 2,
      edges: 2,
      importEdges: 1,
      callEdges: 1,
    });
  });

  it("records consumer to provider dependency direction", () => {
    const graph = buildDependencyGraph({ repoName: "demo", commitSha: "abc", files });
    const importEdge = graph.edges.find((edge) => edge.kind === "import");
    expect(importEdge?.from).toBe("file:src/a.ts");
    expect(importEdge?.to).toBe("file:src/b.ts");
    expect(importEdge?.direction).toBe("dependency");
    expect(importEdge?.ref).toEqual({ file: "src/a.ts", startLine: 1, endLine: 1 });
    expect(graph.nodes.find((node) => node.id === "file:src/b.ts")?.aliases).toEqual(["./b"]);
  });

  it("adds call edges only for imported symbols that are invoked", () => {
    const graph = buildDependencyGraph({
      repoName: "demo",
      commitSha: "abc",
      files: [
        { path: "src/c.ts", content: 'import { unused } from "./d";\nunused;\n' },
        { path: "src/d.ts", content: "export const unused = 1;\n" },
      ],
    });
    expect(graph.edges.filter((edge) => edge.kind === "call")).toHaveLength(0);
  });
});
