import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { verifyRefList } from "./citations";
import { packRepository, type PackResult } from "./packer";
import {
  CascadeHopSchema,
  SimulationResultSchema,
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
});

export type SimulationPayload = z.infer<typeof SimulationPayloadSchema>;

export type SimulationTrigger = { kind: "fault"; input: string } | { kind: "diff"; input: string };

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

function buildSimulatePrompt(pack: PackResult, chaosmap: ChaosMap, trigger: SimulationTrigger): ChatMessage[] {
  const system =
    "You are ChaosMap's blast-radius simulator. You reason over an ENTIRE repository in one context window and trace cascading failures across the stack. You only cite real files and line ranges.";

  const triggerBlock =
    trigger.kind === "fault"
      ? `CHAOS FAULT\n${trigger.input}`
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
- "mechanism" is one plain-English sentence describing how the failure propagates.
- "ref" is the exact file and line range that proves the mechanism, using the line numbers from the snapshot.

Explicitly check for: missing try/catch, missing timeouts, missing idempotency keys, and schema mismatches between files that use different variable names for the same payload.

Also write a runnable Vitest regression test that reproduces the highest-severity unguarded failure. Keep it focused and importable in the repository's test setup.

Return ONLY JSON:
{
  "hops": [{ "hop": 1, "nodeId": "...", "severity": "...", "mechanism": "...", "ref": { "file": "...", "startLine": 1, "endLine": 2, "symbol": "optional" } }],
  "regressionTest": { "filename": "*.chaosmap.test.ts", "framework": "vitest", "code": "...", "targetRef": { "file": "...", "startLine": 1, "endLine": 2 } }
}
No prose, no markdown fences.

OUTPUT CONTRACT
{"hops":[{"hop":1,"nodeId":"webhook:stripe","severity":"SILENT_CORRUPTION","mechanism":"Duplicate event is processed twice because there is no idempotency key.","ref":{"file":"apps/web/app/api/webhooks/stripe/route.ts","startLine":14,"endLine":22}}],"regressionTest":{"filename":"stripe.chaosmap.test.ts","framework":"vitest","code":"import { describe, it, expect } from 'vitest';","targetRef":{"file":"apps/web/app/api/webhooks/stripe/route.ts","startLine":14,"endLine":22}}}

Every "ref" and "targetRef" is an OBJECT with "file" (string), "startLine" (number) and "endLine" (number). Never use "lines", never use a string as a ref, never use "L16-L16" notation.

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
    for (const hop of payload.hops) {
      if (!nodeIds.has(hop.nodeId)) {
        issues.push(`hop ${hop.hop}: nodeId "${hop.nodeId}" does not exist in the architecture graph`);
      }
    }

    if (payload.regressionTest?.framework !== "vitest") {
      issues.push("regressionTest.framework must be vitest");
    }
    if (payload.regressionTest && !payload.regressionTest.filename.endsWith(".chaosmap.test.ts")) {
      issues.push(`regressionTest.filename must end with .chaosmap.test.ts, got "${payload.regressionTest.filename}"`);
    }

    const refIssues = await verifyRefList(options.root, [
      ...payload.hops.map((hop) => ({ id: `hop ${hop.hop} (${hop.nodeId})`, kind: "hop", ref: hop.ref })),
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
