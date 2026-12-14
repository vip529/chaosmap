import { parse } from "@babel/parser";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GraphEdge, GraphNode, Ref } from "./schemas";

export interface CitationIssue {
  id: string;
  kind: string;
  message: string;
}

export interface RefEntry {
  id: string;
  kind: string;
  ref: Ref;
}

// A precise excerpt inside a named function can omit its declaration line.
// Only trust complete, parsed function boundaries, never the nearest name above it.
function enclosingFunction(lines: string[], ref: Ref, symbol: string): boolean {
  if (!/\.[cm]?[jt]sx?$/.test(ref.file)) return false;
  try {
    const program = parse(lines.join("\n"), {
      sourceType: "unambiguous",
      plugins: /x$/.test(ref.file) ? ["typescript", "jsx"] : ["typescript"],
    }).program;
    return program.body.some(statement => {
      const node = statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration : statement;
      if (!node) return false;
      if (node.type === "FunctionDeclaration" && node.id?.name === symbol && node.body.loc) {
        return node.body.loc.start.line <= ref.startLine && node.body.loc.end.line >= ref.endLine;
      }
      if (node.type !== "VariableDeclaration") return false;
      return node.declarations.some(({id, init}) =>
        id.type === "Identifier" && id.name === symbol &&
        (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") &&
        init.body.loc && init.body.loc.start.line <= ref.startLine && init.body.loc.end.line >= ref.endLine);
    });
  } catch {
    return false;
  }
}

export async function verifyRefList(root: string, entries: RefEntry[]): Promise<CitationIssue[]> {
  const fileCache = new Map<string, string[] | null>();

  async function fileLines(file: string): Promise<string[] | null> {
    const cached = fileCache.get(file);
    if (cached !== undefined) return cached;
    let lines: string[] | null = null;
    try {
      lines = (await readFile(join(root, file), "utf8")).split(/\r?\n/);
    } catch {
      lines = null;
    }
    fileCache.set(file, lines);
    return lines;
  }

  const issues: CitationIssue[] = [];
  for (const entry of entries) {
    const { ref } = entry;
    const lines = await fileLines(ref.file);
    if (!lines) {
      issues.push({ id: entry.id, kind: entry.kind, message: `file does not exist: ${ref.file}` });
      continue;
    }
    if (ref.startLine < 1 || ref.endLine > lines.length || ref.endLine < ref.startLine) {
      issues.push({
        id: entry.id,
        kind: entry.kind,
        message: `line range out of bounds: ${ref.file}:${ref.startLine}-${ref.endLine} (file has ${lines.length} lines)`,
      });
      continue;
    }
    if (ref.symbol) {
      const symbol = ref.symbol;
      const slice = lines.slice(ref.startLine - 1, ref.endLine).join("\n");
      if (!slice.includes(symbol) && !enclosingFunction(lines, ref, symbol)) {
        const foundAt = lines.findIndex((line) => line.includes(symbol));
        issues.push({
          id: entry.id,
          kind: entry.kind,
          message:
            foundAt >= 0
              ? `symbol "${symbol}" is at line ${foundAt + 1}, not inside ${ref.file}:${ref.startLine}-${ref.endLine}`
              : `symbol "${symbol}" does not appear anywhere in ${ref.file}`,
        });
      }
    }
  }
  return issues;
}

interface GraphPayload {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export async function verifyCitations(root: string, payload: GraphPayload): Promise<CitationIssue[]> {
  const issues: CitationIssue[] = [];

  const nodeIds = new Set<string>();
  for (const node of payload.nodes) {
    if (nodeIds.has(node.id)) {
      issues.push({ id: node.id, kind: "node", message: `duplicate node id: ${node.id}` });
    }
    nodeIds.add(node.id);
  }

  const edgeIds = new Set<string>();
  for (const edge of payload.edges) {
    if (edgeIds.has(edge.id)) {
      issues.push({ id: edge.id, kind: "edge", message: `duplicate edge id: ${edge.id}` });
    }
    edgeIds.add(edge.id);
    if (!nodeIds.has(edge.from)) {
      issues.push({ id: edge.id, kind: "edge", message: `edge references unknown source node: ${edge.from}` });
    }
    if (!nodeIds.has(edge.to)) {
      issues.push({ id: edge.id, kind: "edge", message: `edge references unknown target node: ${edge.to}` });
    }
  }

  issues.push(
    ...(await verifyRefList(root, [
      ...payload.nodes.map((node) => ({ id: node.id, kind: "node", ref: node.ref })),
      ...payload.edges.map((edge) => ({ id: edge.id, kind: "edge", ref: edge.ref })),
    ])),
  );

  return issues;
}
