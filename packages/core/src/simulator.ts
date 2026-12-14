import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { verifyRefList } from "./citations";
import { predecessorsOf, validateCascade } from "./cascade";
import { evidenceForHops } from "./evidence";
import { packRepository, type PackResult } from "./packer";
import {
  CascadeHopSchema,
  ProposedEdgeSchema,
  SimulationResultSchema,
  type CascadeHop,
  type ChaosMap,
  type SimulationResult,
} from "./schemas";
import { SavantClient, stripCodeFences, type ChatMessage, type SavantUsage } from "./savant";

export const RegressionTestSchema = z.object({
  filename: z.string().min(1),
  framework: z.enum(["vitest", "jest"]),
  code: z.string().min(1),
  expectedFailure: z.string().min(1).optional(),
  targetRef: z.object({
    file: z.string().min(1),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
});

export const SimulationPayloadSchema = z.object({
  hops: z.array(CascadeHopSchema).min(1),
  regressionTest: RegressionTestSchema.optional(),
  proposedEdges: z.array(ProposedEdgeSchema).optional(),
});

export type SimulationPayload = z.infer<typeof SimulationPayloadSchema>;

export type SimulationTrigger = { kind: "fault"; input: string; startNode?: string } | { kind: "diff"; input: string };

export interface SimulateOptions {
  root: string;
  client: SavantClient;
  chaosmap: ChaosMap;
  trigger: SimulationTrigger;
  outDir?: string;
  maxTokens?: number;
  maxRepairAttempts?: number;
  force?: boolean;
  log?: (message: string) => void;
}

export interface SimulateResult {
  simulation: SimulationResult;
  simulationPath: string;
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

export function faultBrief(input: string, startNode?: string): string {
  return startNode ? `${input} Start at ${startNode}.` : input;
}

export function startIssue(startNode: string | undefined, firstNode: string | undefined) {
  if (startNode && firstNode !== startNode) return `The first hop must start at ${startNode}, not ${firstNode}.`;
  return undefined;
}

export function buildSimulatePrompt(pack: PackResult, chaosmap: ChaosMap, trigger: SimulationTrigger): ChatMessage[] {
  const system =
    "You are ChaosMap's blast-radius simulator. You reason over an ENTIRE repository in one context window and trace cascading failures across the stack. You only cite real files and line ranges.";

  const triggerBlock =
    trigger.kind === "fault"
      ? `CHAOS FAULT\n${faultBrief(trigger.input, trigger.startNode)}`
      : `PULL REQUEST DIFF\n${trigger.input}`;

  const user = `Repository "${pack.repo}" at commit ${pack.commitSha}. The complete line-numbered source follows at the end.

ARCHITECTURE GRAPH (chaosmap.json)
${JSON.stringify({ nodes: chaosmap.nodes, edges: chaosmap.edges }, null, 2)}

TRIGGER
${triggerBlock}

TASK
Trace the cascading failure hop by hop, starting from the first component the trigger actually hits.

For every hop:
- "nodeId" MUST be an id that exists in the architecture graph above.
- "severity" is HARD_CRASH, SILENT_CORRUPTION or GRACEFUL_DEGRADE.
- "effect" is one of failure, success, retry, recovery, guard, reset.
- "guardCondition" is the condition that must hold for this transition, when one exists.
- "predecessors" lists the hop numbers this step directly follows. Omit it only when this step follows the previous hop. Siblings share a predecessor; a sibling is not the cause of another sibling.
- "branch" names a parallel branch, and "terminal": true marks a step with no further effect.
- "mechanism" is one plain-English sentence describing how the failure propagates.
- "ref" is the exact file and line range that proves the mechanism, using the line numbers from the snapshot.

Each hop after the first must follow a predecessor through a directed edge in the architecture graph, or through an entry in "proposedEdges" backed by source. If there is no edge, do not invent the jump.
Distinguish a retry from a failure, a recovery from a success, a reset from an early return, and a guard from the effect it prevents. Do not describe a path the code does not take.
List a missing relationship in "proposedEdges" with its source ref and condition instead of silently assuming it.

Explicitly check for: missing try/catch, missing timeouts, missing idempotency keys, and schema mismatches between files that use different variable names for the same payload.

Also write a runnable Vitest regression test that reproduces the highest-severity unguarded failure. Keep it focused and importable in the repository's test setup.

Return ONLY JSON:
{
  "hops": [{ "hop": 1, "nodeId": "...", "severity": "...", "effect": "failure", "guardCondition": "optional", "predecessors": [1], "branch": "optional", "terminal": false, "mechanism": "...", "ref": { "file": "...", "startLine": 1, "endLine": 2, "symbol": "optional" } }],
  "proposedEdges": [{ "from": "...", "to": "...", "kind": "calls", "condition": "optional", "ref": { "file": "...", "startLine": 1, "endLine": 2 } }],
  "regressionTest": { "filename": "*.chaosmap.test.ts", "framework": "vitest", "code": "...", "expectedFailure": "the assertion text the test should produce", "targetRef": { "file": "...", "startLine": 1, "endLine": 2 } }
}
No prose, no markdown fences.

Keep every step within the stated workflow. When a start node is specified, use that exact nodeId for hop 1.
Follow calls, data flow and error handling in the supplied source. Stop at a handled boundary or when evidence runs out.
For each transition, inspect the caller's guard before describing the callee. State the required condition in the mechanism.
If success and failure paths differ, distinguish their effects, including resets and early returns. Do not assume a retry failed.
Distinguish conditional effects from observed behavior. Do not invent downstream effects to lengthen a chain.
Use an existing graph node ID for each hop. Cite the specific lines that support its mechanism.
Every ref and targetRef must contain file, startLine and endLine. Use one-based inclusive line numbers.
The test filename must end in .chaosmap.test.ts.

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
  return `Your previous JSON output was rejected. Fix ALL of the following problems and return the COMPLETE corrected JSON object with "hops" and "regressionTest".

PROBLEMS
${shown.map((issue) => `- ${issue}`).join("\n")}${extra}

Keep valid hops unchanged, correct or remove invalid ones, and do not invent files or line numbers. Return only JSON.`;
}

export function causalWarningsFor(chaosmap: ChaosMap, hops: CascadeHop[]): string[] {
  const warnings: string[] = [];
  const edgePairs = new Set(chaosmap.edges.map((edge) => `${edge.from}->${edge.to}`));
  const predecessors = predecessorsOf(hops);
  const byNumber = new Map(hops.map((hop) => [hop.hop, hop]));
  for (const [index, hop] of hops.entries()) {
    for (const predecessorHop of predecessors[index] ?? []) {
      const previous = byNumber.get(predecessorHop);
      if (!previous) continue;
      if (!edgePairs.has(`${previous.nodeId}->${hop.nodeId}`)) {
        warnings.push(
          `hop ${hop.hop}: unsupported causal jump from ${previous.nodeId} (step ${predecessorHop}) to ${hop.nodeId} (no directed edge in the chaos map)`,
        );
      }
    }
    const failureWords = /throw|error|fail|reject|timeout|crash|\b5\d\d\b/i;
    if (hop.effect === "success" && failureWords.test(hop.mechanism)) {
      warnings.push(`hop ${hop.hop}: effect is "success" but the mechanism describes a failure`);
    }
    if (hop.effect === "recovery" && /no |without |missing /i.test(hop.mechanism)) {
      warnings.push(
        `hop ${hop.hop}: effect is "recovery" but the mechanism describes a missing guard`,
      );
    }
  }
  return warnings;
}

export async function simulateRepository(options: SimulateOptions): Promise<SimulateResult> {
  const log = options.log ?? (() => {});
  const outDir = options.outDir ?? join(options.root, ".chaosmap");
  const maxRepair = options.maxRepairAttempts ?? 2;

  const pack = await packRepository({
    root: options.root,
    outDir,
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    ...(options.force === undefined ? {} : { force: options.force }),
  });
  log(`packed ${pack.files.length} files, ~${pack.estTokens} tokens`);

  if (pack.commitSha !== options.chaosmap.repo.commitSha) throw new Error("Map and checkout commits differ. Rebuild the map.");
  const startNode = options.trigger.kind === "fault" ? options.trigger.startNode : undefined;
  if (startNode && !options.chaosmap.nodes.some(node => node.id === startNode)) {
    throw new Error(`Unknown start node: ${startNode}. Choose a node from this map.`);
  }
  const baseMessages = buildSimulatePrompt(pack, options.chaosmap, options.trigger);
  let messages = baseMessages;
  let usage: SavantUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  let lastIssues: string[] = [];
  const nodeIds = new Set(options.chaosmap.nodes.map((node) => node.id));

  await mkdir(outDir, { recursive: true });

  for (let attempt = 1; attempt <= maxRepair + 1; attempt += 1) {
    log(`Savant simulate attempt ${attempt}/${maxRepair + 1}`);
    const response = await options.client.complete(messages);
    usage = addUsage(usage, response.usage);
    log(
      `attempt ${attempt} usage: ${response.usage.promptTokens} in / ${response.usage.completionTokens} out`,
    );

    const rawPath = join(outDir, `simulate.attempt-${attempt}.raw.txt`);
    await writeFile(rawPath, response.content);

    let payload: SimulationPayload;
    try {
      payload = SimulationPayloadSchema.parse(JSON.parse(stripCodeFences(response.content)));
    } catch (error) {
      lastIssues = [
        `output is not valid JSON for the simulation schema: ${error instanceof Error ? error.message : String(error)}`,
      ];
      log(`attempt ${attempt} rejected: invalid JSON (raw saved to ${rawPath})`);
      messages = [
        ...baseMessages,
        { role: "assistant", content: response.content.slice(0, 100_000) },
        { role: "user", content: buildRepairMessage(lastIssues) },
      ];
      continue;
    }

    const issues: string[] = [];
    const causalWarnings = causalWarningsFor(options.chaosmap, payload.hops);
    const issue = startIssue(startNode, payload.hops[0]?.nodeId);
    if (issue) issues.push(issue);
    for (const [index, hop] of payload.hops.entries()) {
      if (hop.hop !== index + 1) issues.push("Number hops consecutively from 1.");
      if (!nodeIds.has(hop.nodeId)) {
        issues.push(`hop ${hop.hop}: nodeId "${hop.nodeId}" does not exist in the architecture graph`);
      }
    }
    for (const cascadeIssue of validateCascade(payload.hops)) {
      issues.push(
        `cascade ${cascadeIssue.kind} at hop ${cascadeIssue.hop}: ${cascadeIssue.message}`,
      );
    }
    const knownNodes = new Set([...nodeIds, ...payload.hops.map((hop) => hop.nodeId)]);
    for (const edge of payload.proposedEdges ?? []) {
      if (!knownNodes.has(edge.from) || !knownNodes.has(edge.to)) {
        issues.push(`proposed edge ${edge.from}->${edge.to}: unknown node`);
      }
    }
    for (const warning of causalWarnings) log(`causal warning: ${warning}`);

    if (payload.regressionTest?.framework !== "vitest") {
      issues.push("regressionTest.framework must be vitest");
    }
    if (payload.regressionTest && !payload.regressionTest.filename.endsWith(".chaosmap.test.ts")) {
      issues.push(`regressionTest.filename must end with .chaosmap.test.ts, got "${payload.regressionTest.filename}"`);
    }

    const refIssues = await verifyRefList(options.root, [
      ...payload.hops.map((hop) => ({ id: `hop ${hop.hop} (${hop.nodeId})`, kind: "hop", ref: hop.ref })),
      ...(payload.proposedEdges ?? []).map((edge) => ({
        id: `proposed edge ${edge.from}->${edge.to}`,
        kind: "edge",
        ref: edge.ref,
      })),
      ...(payload.regressionTest
        ? [{ id: payload.regressionTest.filename, kind: "test", ref: payload.regressionTest.targetRef }]
        : []),
    ]);
    issues.push(...refIssues.map((issue) => `${issue.kind} ${issue.id}: ${issue.message}`));

    if (issues.length > 0) {
      lastIssues = issues;
      log(`attempt ${attempt} rejected: ${issues.length} issues`);
      messages = [
        ...baseMessages,
        { role: "assistant", content: response.content.slice(0, 100_000) },
        { role: "user", content: buildRepairMessage(lastIssues) },
      ];
      continue;
    }

    const simulation: SimulationResult = SimulationResultSchema.parse({
      version: 1,
      chaosmapCommit: options.chaosmap.repo.commitSha,
      trigger: options.trigger,
      hops: payload.hops,
      evidence: await evidenceForHops(options.root, options.chaosmap, payload.hops, {
        citationsVerified: true,
      }),
      ...(payload.proposedEdges === undefined ? {} : { proposedEdges: payload.proposedEdges }),
      ...(payload.regressionTest === undefined ? {} : { regressionTest: payload.regressionTest }),
    });

    const simulationPath = join(outDir, "simulation.json");
    await writeFile(simulationPath, JSON.stringify(simulation, null, 2));
    await writeFile(
      join(outDir, "simulate.summary.json"),
      JSON.stringify(
        {
          attempts: attempt,
          usage,
          hops: simulation.hops.length,
          severities: simulation.hops.map((hop) => hop.severity),
          causalWarnings,
          proposedEdges: simulation.proposedEdges?.length ?? 0,
          hasRegressionTest: simulation.regressionTest !== undefined,
        },
        null,
        2,
      ),
    );
    log(`cascade accepted: ${simulation.hops.length} hops`);
    return { simulation, simulationPath, pack, attempts: attempt, usage };
  }

  throw new Error(
    `Simulation failed after ${maxRepair + 1} attempts:\n${lastIssues.slice(0, 20).join("\n")}`,
  );
}

export async function readJsonFile(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}
