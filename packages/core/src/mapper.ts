import { snapshotDependencies, dependencyHints } from "./dependencyGraph";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { verifyCitations } from "./citations";
import { packRepository, type PackResult } from "./packer";
import {
  ChaosMapSchema,
  GraphEdgeSchema,
  GraphNodeSchema,
  type ChaosMap,
} from "./schemas";
import { SavantClient, stripCodeFences, type ChatMessage, type SavantUsage } from "./savant";

export const GraphPayloadSchema = z.object({
  nodes: z.array(GraphNodeSchema).min(1),
  edges: z.array(GraphEdgeSchema),
});

export type GraphPayload = z.infer<typeof GraphPayloadSchema>;

export interface MapOptions {
  root: string;
  client: SavantClient;
  outDir?: string;
  maxTokens?: number;
  maxNodes?: number;
  maxRepairAttempts?: number;
  force?: boolean;
  log?: (message: string) => void;
}

export interface MapResult {
  chaosmap: ChaosMap;
  chaosmapPath: string;
  pack: PackResult;
  attempts: number;
  usage: SavantUsage;
}

function addUsage(a: SavantUsage, b: SavantUsage): SavantUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

export function buildMapPrompt(pack: PackResult, maxNodes: number, graph = snapshotDependencies(pack)): ChatMessage[] {
  const system =
    "You are ChaosMap, an architecture compiler. You read an ENTIRE repository in one context window and return a runtime architecture graph as strict JSON. You never invent files or line numbers.";

  const user = `Below is the complete packed repository "${pack.repo}" at commit ${pack.commitSha}. Every file is delimited by "=== FILE: path (L1-LN) ===" and every line is prefixed with its 1-based line number.

TASK
Extract the runtime architecture graph: every API route, middleware, auth guard, background worker, queue, database/table, cache, webhook handler and external service that matters at runtime, plus directed edges between them.

RULES
1. Return at most ${maxNodes} nodes. Prefer the most architecturally significant components over completeness.
2. Every "ref" MUST point to a real file in the snapshot and to a line range that contains the referenced definition or call site. Never guess line numbers.
3. Include implicit couplings: shared cache keys, raw SQL queries, webhook handlers, background jobs.
4. "id" is a short stable slug such as "api:POST /api/links" or "worker:link-usage". Edges must reference existing node ids.
5. Allowed node types: client, api_route, middleware, auth_guard, worker, queue, database, table, cache, webhook, external_service.
6. Allowed edge kinds: http, calls, reads, writes, queries, publishes, consumes, emits, guards, webhook_in, webhook_out.
7. Return ONLY a JSON object: {"nodes": [...], "edges": [...]}. No prose, no markdown fences.

OUTPUT CONTRACT
{"nodes":[{"id":"api:POST /api/links","type":"api_route","name":"Create link","ref":{"file":"apps/web/app/api/links/route.ts","startLine":21,"endLine":88,"symbol":"POST"}}],"edges":[{"id":"e1","from":"api:POST /api/links","to":"table:Link","kind":"writes","ref":{"file":"apps/web/app/api/links/route.ts","startLine":61,"endLine":74}}]}

Every "ref" is an OBJECT with exactly:
- "file": string, a path from the snapshot
- "startLine": number
- "endLine": number
- "symbol": optional string that appears inside that line range
Never use "lines", never use a string as a ref, never use "L16-L16" notation.

${dependencyHints(graph)}

REPOSITORY
${pack.text}`;

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function buildRepairMessage(issues: string[]): string {
  const shown = issues.slice(0, 40);
  const extra = issues.length > shown.length ? `\n...and ${issues.length - shown.length} more.` : "";
  return `Your previous JSON output was rejected. Fix ALL of the following problems and return the COMPLETE corrected JSON object with "nodes" and "edges".

PROBLEMS
${shown.map((issue) => `- ${issue}`).join("\n")}${extra}

Keep valid entries unchanged, correct or remove invalid ones, and do not invent files or line numbers. Return only JSON.`;
}

function repairMessages(
  baseMessages: ChatMessage[],
  previous: string,
  issues: string[],
): ChatMessage[] {
  return [
    ...baseMessages,
    { role: "assistant", content: previous.slice(0, 100_000) },
    { role: "user", content: buildRepairMessage(issues) },
  ];
}

export async function mapRepository(options: MapOptions): Promise<MapResult> {
  const log = options.log ?? (() => {});
  const outDir = options.outDir ?? join(options.root, ".chaosmap");
  const maxRepair = options.maxRepairAttempts ?? 2;
  const maxNodes = options.maxNodes ?? 120;

  const pack = await packRepository({
    root: options.root,
    outDir,
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    ...(options.force === undefined ? {} : { force: options.force }),
  });
  log(`packed ${pack.files.length} files, ${pack.totalLines} lines, ~${pack.estTokens} tokens`);

  const graph = snapshotDependencies(pack);
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "dependencies.json"), JSON.stringify(graph));
  const baseMessages = buildMapPrompt(pack, maxNodes, graph);
  let messages = baseMessages;
  let usage: SavantUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let lastIssues: string[] = [];

  for (let attempt = 1; attempt <= maxRepair + 1; attempt += 1) {
    log(`Savant map attempt ${attempt}/${maxRepair + 1}`);
    const response = await options.client.complete(messages);
    usage = addUsage(usage, response.usage);
    log(
      `attempt ${attempt} usage: ${response.usage.promptTokens} in / ${response.usage.completionTokens} out`,
    );

    const rawPath = join(outDir, `map.attempt-${attempt}.raw.txt`);
    await writeFile(rawPath, response.content);

    let payload: GraphPayload;
    try {
      payload = GraphPayloadSchema.parse(JSON.parse(stripCodeFences(response.content)));
    } catch (error) {
      lastIssues = [
        `output is not valid JSON for the graph schema: ${error instanceof Error ? error.message : String(error)}`,
      ];
      log(`attempt ${attempt} rejected: invalid JSON (raw saved to ${rawPath})`);
      messages = repairMessages(baseMessages, response.content, lastIssues);
      continue;
    }

    const issues = await verifyCitations(options.root, payload);
    if (issues.length > 0) {
      lastIssues = issues.map((issue) => `${issue.kind} ${issue.id}: ${issue.message}`);
      log(`attempt ${attempt} rejected: ${issues.length} citation issues`);
      messages = repairMessages(baseMessages, response.content, lastIssues);
      continue;
    }

    const chaosmap: ChaosMap = ChaosMapSchema.parse({
      version: 1,
      repo: { name: pack.repo, commitSha: pack.commitSha, root: options.root },
      generatedAt: new Date().toISOString(),
      model: options.client.model,
      nodes: payload.nodes,
      edges: payload.edges,
    });

    const chaosmapPath = join(outDir, "chaosmap.json");
    await writeFile(chaosmapPath, JSON.stringify(chaosmap, null, 2));
    await writeFile(
      join(outDir, "map.summary.json"),
      JSON.stringify(
        {
          attempts: attempt,
          usage,
          nodes: chaosmap.nodes.length,
          edges: chaosmap.edges.length,
          packedFiles: pack.files.length,
          packedTokens: pack.estTokens,
        },
        null,
        2,
      ),
    );
    log(`graph accepted: ${chaosmap.nodes.length} nodes, ${chaosmap.edges.length} edges`);
    return { chaosmap, chaosmapPath, pack, attempts: attempt, usage };
  }

  throw new Error(
    `ChaosMap graph failed after ${maxRepair + 1} attempts:\n${lastIssues.slice(0, 20).join("\n")}`,
  );
}
