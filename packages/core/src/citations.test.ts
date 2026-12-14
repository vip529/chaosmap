import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyCitations } from "./citations";
import type { Ref } from "./schemas";

const roots: string[] = [];

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "chaosmap-cite-"));
  roots.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(
    join(root, "src", "a.ts"),
    "export function alpha() {\n  return 1;\n}\n\nexport function beta() {}\n",
  );
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function ref(startLine: number, endLine: number, symbol?: string): Ref {
  return { file: "src/a.ts", startLine, endLine, ...(symbol ? { symbol } : {}) };
}

describe("verifyCitations", () => {
  it("reports missing files, bad ranges, misplaced symbols and broken edges", async () => {
    const root = await makeRepo();
    const issues = await verifyCitations(root, {
      nodes: [
        { id: "ok", type: "api_route", name: "ok", ref: ref(1, 3, "alpha") },
        { id: "missing", type: "cache", name: "missing", ref: { file: "src/nope.ts", startLine: 1, endLine: 2 } },
        { id: "range", type: "table", name: "range", ref: ref(4, 99) },
        { id: "symbol", type: "worker", name: "symbol", ref: ref(1, 2, "beta") },
        { id: "dup", type: "queue", name: "dup", ref: ref(1, 1) },
        { id: "dup", type: "queue", name: "dup", ref: ref(1, 1) },
      ],
      edges: [
        { id: "e1", from: "ok", to: "ghost", kind: "calls", ref: ref(1, 1) },
        { id: "e1", from: "ok", to: "ok", kind: "calls", ref: ref(1, 1) },
      ],
    });

    const messages = issues.map((issue) => issue.message).join("\n");
    expect(messages).toContain("file does not exist");
    expect(messages).toContain("line range out of bounds");
    expect(messages).toContain("is at line 5");
    expect(messages).toContain("duplicate node id");
    expect(messages).toContain("unknown target node");
    expect(messages).toContain("duplicate edge id");
  });

  it("accepts a fully grounded graph", async () => {
    const root = await makeRepo();
    const issues = await verifyCitations(root, {
      nodes: [{ id: "ok", type: "api_route", name: "ok", ref: ref(1, 3, "alpha") }],
      edges: [{ id: "e1", from: "ok", to: "ok", kind: "calls", ref: ref(1, 1) }],
    });
    expect(issues).toEqual([]);
  });
});

it("accepts a function body excerpt but rejects a range that crosses the closing brace", async () => {
  const root = await makeRepo();
  const issues = await verifyCitations(root, {
    nodes: [
      { id: "body", type: "worker", name: "body", ref: ref(2, 2, "alpha") },
      { id: "outside", type: "worker", name: "outside", ref: ref(2, 4, "alpha") },
    ], edges: [],
  });
  expect(issues.map(issue => issue.id)).toEqual(["outside"]);
});
