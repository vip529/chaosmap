import { parsePackedSnapshot } from "./snapshot";
import type { PackResult } from "./packer";
import { importSpecifiers, resolveCandidates } from "./evidence";

export interface SourceRange {
  file: string;
  startLine: number;
  endLine: number;
}

export interface DependencyFile {
  path: string;
  content: string;
}

export interface DependencyNode {
  id: string;
  kind: "file" | "function";
  name: string;
  aliases: string[];
  range: SourceRange;
}

export interface DependencyEdge {
  id: string;
  from: string;
  to: string;
  kind: "import" | "call" | "re-export";
  direction: "dependency";
  ref: SourceRange;
}

export interface DependencyGraph {
  version: 1;
  repo: { name: string; commitSha: string };
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  overview: {
    files: number;
    functions: number;
    edges: number;
    importEdges: number;
    callEdges: number;
  };
}

const FUNCTION_PATTERN =
  /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|[A-Za-z_$])/;

function lineCount(content: string): number {
  return content.replace(/\r?\n$/, "").split(/\r?\n/).length;
}

function functionNodes(file: DependencyFile): DependencyNode[] {
  const lines = file.content.replace(/\r?\n$/, "").split(/\r?\n/);
  const starts: Array<{ name: string; line: number }> = [];
  lines.forEach((line, index) => {
    const match = FUNCTION_PATTERN.exec(line);
    const name = match?.[1] ?? match?.[2];
    if (name) starts.push({ name, line: index + 1 });
  });
  return starts.map((entry, index) => {
    const next = starts[index + 1];
    const endLine = next ? next.line - 1 : lines.length;
    return {
      id: `fn:${file.path}#${entry.name}`,
      kind: "function",
      name: entry.name,
      aliases: [],
      range: { file: file.path, startLine: entry.line, endLine },
    };
  });
}

function lineOf(content: string, needle: string): number {
  const index = content.indexOf(needle);
  if (index < 0) return 1;
  return content.slice(0, index).split("\n").length;
}

function namedImports(content: string, specifier: string): string[] {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names: string[] = [];
  const pattern = new RegExp(`import\\s+(?:([\\w$]+)\\s*,?\\s*)?(?:\\{([^}]*)\\})?\\s*from\\s+["']${escaped}["']`, "g");
  for (const match of content.matchAll(pattern)) {
    if (match[1]) names.push(match[1]);
    for (const part of (match[2] ?? "").split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.push(name);
    }
  }
  return names;
}

function findCall(content: string, symbol: string): number | null {
  const lines = content.split(/\r?\n/);
  const pattern = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`);
  const index = lines.findIndex((line) => pattern.test(line) && !line.trim().startsWith("import"));
  return index < 0 ? null : index + 1;
}

export function buildDependencyGraph(input: {
  repoName: string;
  commitSha: string;
  files: DependencyFile[];
}): DependencyGraph {
  const byPath = new Map(input.files.map((file) => [file.path, file]));
  const nodes: DependencyNode[] = [];
  const aliasMap = new Map<string, Set<string>>();
  const edges: DependencyEdge[] = [];

  for (const file of input.files) {
    const range: SourceRange = {
      file: file.path,
      startLine: 1,
      endLine: lineCount(file.content),
    };
    nodes.push({ id: `file:${file.path}`, kind: "file", name: file.path, aliases: [], range });
    nodes.push(...functionNodes(file));
  }

  for (const file of input.files) {
    const from = `file:${file.path}`;
    for (const specifier of new Set(importSpecifiers(file.content))) {
      const target = resolveCandidates(specifier, file.path).find((candidate) => byPath.has(candidate));
      if (!target) continue;
      const aliases = aliasMap.get(target) ?? new Set<string>();
      aliases.add(specifier);
      aliasMap.set(target, aliases);

      const line = lineOf(file.content, specifier);
      edges.push({
        id: `dep:${from}->file:${target}:import`,
        from,
        to: `file:${target}`,
        kind: "import",
        direction: "dependency",
        ref: { file: file.path, startLine: line, endLine: line },
      });

      for (const symbol of namedImports(file.content, specifier)) {
        const callLine = findCall(file.content, symbol);
        if (callLine === null) continue;
        edges.push({
          id: `dep:${from}->file:${target}:call:${symbol}`,
          from,
          to: `file:${target}`,
          kind: "call",
          direction: "dependency",
          ref: { file: file.path, startLine: callLine, endLine: callLine },
        });
      }
    }
  }

  for (const node of nodes) {
    node.aliases = [...(aliasMap.get(node.range.file) ?? [])];
  }

  return {
    version: 1,
    repo: { name: input.repoName, commitSha: input.commitSha },
    nodes,
    edges,
    overview: {
      files: nodes.filter((node) => node.kind === "file").length,
      functions: nodes.filter((node) => node.kind === "function").length,
      edges: edges.length,
      importEdges: edges.filter((edge) => edge.kind === "import").length,
      callEdges: edges.filter((edge) => edge.kind === "call").length,
    },
  };
}

// Derive hints from the exact snapshot, including its exclusions and token limit.
export function snapshotDependencies(pack: Pick<PackResult, "repo" | "commitSha" | "text">) {
  return buildDependencyGraph({
    repoName: pack.repo, commitSha: pack.commitSha,
    files: parsePackedSnapshot(pack.text).map(({ file, text }) => ({ path: file, content: text })),
  });
}

export function dependencyHints(graph: DependencyGraph): string {
  const files = graph.nodes.filter(node => node.kind === "file");
  const ids = new Map(files.map((node, i) => [node.id, i]));
  const lines = files.map((node, i) => [i + " " + node.range.file]);
  for (const node of graph.nodes) {
    if (node.kind !== "function") continue;
    const index = ids.get("file:" + node.range.file);
    if (index !== undefined) lines[index]?.push(node.name + "@" + node.range.startLine);
  }
  for (const edge of graph.edges) {
    const index = ids.get(edge.from);
    if (index !== undefined) lines[index]?.push(edge.kind + ">" + ids.get(edge.to) + "@" + edge.ref.startLine);
  }
  return [
    "STATIC INDEX (heuristic only): file number, path, symbols@line and consumer dependencies kind>providerNumber@line.",
    "Verify against source. A caller depends on a provider. Failures can travel back to the caller only if its error handling permits. An import alone proves no runtime effect.",
    ...lines.map(line => line.join(" ")),
  ].join("\n");
}
