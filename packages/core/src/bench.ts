import { parsePackedSnapshot, type PackedSection } from "./snapshot";
export { parsePackedSnapshot, type PackedSection } from "./snapshot";

import { predecessorsOf } from "./cascade";
import { faultBrief } from "./simulator";
import MiniSearch from "minisearch";
import { z } from "zod";
import type { ChaosMap, Ref, SimulationResult } from "./schemas";

export const ExpectedOutcomeSchema = z.object({
  file: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  symbol: z.string().min(1).optional(),
  reason: z.string().min(1),
});

export const BenchScenarioSchema = z.object({
  id: z.string().min(1),
  trigger: z.string().min(1),
  query: z.string().min(1).optional(),
  startNode: z.string().min(1).optional(),
  expected: z.array(ExpectedOutcomeSchema).min(1),
  guards: z.array(ExpectedOutcomeSchema).optional(),
});

export const BenchExpectedFileSchema = z.object({
  schemaVersion: z.literal(1),
  repo: z.string().min(1),
  commitSha: z.string().min(1),
  provenance: z.object({
    method: z.string().min(1),
    reviewed: z.boolean(),
    note: z.string().min(1),
  }),
  scenarios: z.array(BenchScenarioSchema).min(1),
});

export type ExpectedOutcome = z.infer<typeof ExpectedOutcomeSchema>;
export type BenchScenario = z.infer<typeof BenchScenarioSchema>;
export type BenchExpectedFile = z.infer<typeof BenchExpectedFileSchema>;

export interface ScenarioOutcomeRow extends ExpectedOutcome {
  ragRetrieved: boolean;
  modelCited: boolean | null;
  ragLineOverlap: boolean;
  modelLineOverlap: boolean | null;
}

export interface GuardRow extends ExpectedOutcome {
  ragLineOverlap: boolean;
  modelLineOverlap: boolean | null;
}

export interface BenchScenarioResult {
  id: string;
  trigger: string;
  query: string;
  expected: ScenarioOutcomeRow[];
  guards: GuardRow[];
  retrievalRecall: number;
  reasoningRecall: number | null;
  retrievalLineRecall: number;
  reasoningLineRecall: number | null;
  guardReach: number | null;
  causalSupport: number | null;
  transitionCounts: { forward: number; reverseOnly: number; unmapped: number };
  testVerification: "verified" | "unverified" | "pending";
  modelStatus: "measured" | "pending";
  retrievedFiles: string[];
}

export interface BenchResult {
  version: 2;
  repo: string;
  commitSha: string;
  topK: number;
  groundTruth: {
    method: string;
    reviewed: boolean;
    note: string;
  };
  scenarios: BenchScenarioResult[];
  summary: {
    scenarios: number;
    measuredScenarios: number;
    avgRetrievalRecall: number;
    avgReasoningRecall: number | null;
    avgRetrievalLineRecall: number;
    avgReasoningLineRecall: number | null;
    avgCausalSupport: number | null;
  };
}

interface Chunk extends Ref {
  id: string;
  file: string;
  text: string;
}

const CHUNK_LINES = 40;

function chunkSection(section: PackedSection): Chunk[] {
  const lines = section.text.split("\n");
  const chunks: Chunk[] = [];
  for (let index = 0; index < lines.length; index += CHUNK_LINES) {
    const text = lines.slice(index, index + CHUNK_LINES).join("\n");
    if (text.trim().length === 0) continue;
    chunks.push({ id: `${section.file}#${index}`, file: section.file, text, startLine: index + 1, endLine: Math.min(index + CHUNK_LINES, lines.length) });
  }
  return chunks;
}

export function scenarioForSimulation(expected: BenchExpectedFile, simulation: SimulationResult) {
  if (simulation.chaosmapCommit !== expected.commitSha) throw new Error("Simulation belongs to a different commit.");
  const { trigger } = simulation;
  const scenario = expected.scenarios.find(s => trigger.kind === "fault" && s.trigger === trigger.input &&
    s.startNode === trigger.startNode && (!s.startNode || simulation.hops[0]?.nodeId === s.startNode));
  if (!scenario) throw new Error("Simulation does not match a benchmark scope. Run simulate --scenario with the current map.");
  return scenario;
}

export function modelCitedFiles(simulation: SimulationResult): string[] {
  return [...new Set(simulation.hops.map((hop) => hop.ref.file))];
}

export interface BenchInput {
  chaosmap: ChaosMap;
  snapshot: string;
  expected: BenchExpectedFile;
  modelRefsByScenario?: Record<string, Ref[]>;
  modelCitedByScenario?: Record<string, string[]>;
  modelHopsByScenario?: Record<string, Pick<SimulationResult["hops"][number], "hop" | "nodeId" | "predecessors">[]>;
  modelNodeIdsByScenario?: Record<string, string[]>;
  testStatusByScenario?: Record<string, "verified" | "unverified" | "pending">;
  topK?: number;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function runBench(input: BenchInput): BenchResult {
  if (input.expected.repo !== input.chaosmap.repo.name) {
    throw new Error(
      `expected outcomes are for "${input.expected.repo}", not "${input.chaosmap.repo.name}"`,
    );
  }
  if (input.expected.commitSha !== input.chaosmap.repo.commitSha) {
    throw new Error("expected outcomes were curated for a different commit");
  }

  const topK = input.topK ?? 12;
  const chunks = parsePackedSnapshot(input.snapshot).flatMap(chunkSection);

  const index = new MiniSearch<Chunk>({
    fields: ["text", "file"],
    storeFields: ["file"],
    idField: "id",
  });
  index.addAll(chunks);
  const byId = new Map(chunks.map(chunk => [chunk.id, chunk]));

  const scenarios: BenchScenarioResult[] = input.expected.scenarios.map((scenario) => {
    const query = scenario.query ?? faultBrief(scenario.trigger, scenario.startNode);
    const results = index
      .search(query, { boost: { file: 2 }, fuzzy: 0.1, prefix: true })
      .slice(0, topK);
    const retrievedFiles = [...new Set(results.map((result) => String(result["file"])))];
    const retrieved = new Set(retrievedFiles);
    const refs = input.modelRefsByScenario?.[scenario.id];
    const modelFiles = refs?.map(ref => ref.file) ?? input.modelCitedByScenario?.[scenario.id];
    const overlaps = (a: Ref, b: Ref) => a.file === b.file && a.startLine <= b.endLine && b.startLine <= a.endLine;
    const modelSet = modelFiles === undefined ? null : new Set(modelFiles);

    const rows: ScenarioOutcomeRow[] = scenario.expected.map((item) => ({
      ...item,
      ragRetrieved: retrieved.has(item.file),
      ragLineOverlap: results.some(hit => overlaps(byId.get(String(hit.id))!, item)),
      modelLineOverlap: refs?.some(ref => overlaps(ref, item)) ?? null,
      modelCited: modelSet === null ? null : modelSet.has(item.file),
    }));

    const guards: GuardRow[] = (scenario.guards ?? []).map((item) => ({
      ...item,
      ragLineOverlap: results.some(hit => overlaps(byId.get(String(hit.id))!, item)),
      modelLineOverlap: refs?.some(ref => overlaps(ref, item)) ?? null,
    }));

    const retrievalHits = rows.filter((row) => row.ragRetrieved).length;
    const modelHits = rows.filter((row) => row.modelCited === true).length;
    const retrievalLineHits = rows.filter((row) => row.ragLineOverlap).length;
    const modelLineHits = rows.filter((row) => row.modelLineOverlap === true).length;
    const guardHits = guards.filter((row) => row.modelLineOverlap === true).length;

    const nodeIds = input.modelNodeIdsByScenario?.[scenario.id];
    const edgePairs = new Set(input.chaosmap.edges.map((edge) => `${edge.from}->${edge.to}`));
    const hops = input.modelHopsByScenario?.[scenario.id] ??
      (nodeIds ?? []).map((nodeId, i) => ({ nodeId, hop: i + 1 }));
    const byHop = new Map(hops.map(hop => [hop.hop, hop.nodeId]));
    const transitionCounts = { forward: 0, reverseOnly: 0, unmapped: 0 };
    predecessorsOf(hops).forEach((parents, index) => {
      const target = hops[index]?.nodeId;
      for (const parent of parents) {
        const from = byHop.get(parent);
        if (edgePairs.has(`${from}->${target}`)) transitionCounts.forward++;
        else if (edgePairs.has(`${target}->${from}`)) transitionCounts.reverseOnly++;
        else transitionCounts.unmapped++;
      }
    });
    const { forward, reverseOnly, unmapped } = transitionCounts;
    const total = forward + reverseOnly + unmapped;
    const causalSupport = total ? forward / total : null;

    return {
      id: scenario.id,
      trigger: scenario.trigger,
      query,
      expected: rows,
      guards,
      retrievalRecall: retrievalHits / rows.length,
      reasoningRecall: modelSet === null ? null : modelHits / rows.length,
      retrievalLineRecall: retrievalLineHits / rows.length,
      reasoningLineRecall: refs === undefined ? null : modelLineHits / rows.length,
      guardReach: guards.length === 0 || refs === undefined ? null : guardHits / guards.length,
      causalSupport,
      transitionCounts,
      testVerification: input.testStatusByScenario?.[scenario.id] ?? "pending",
      modelStatus: modelSet === null ? "pending" : "measured",
      retrievedFiles,
    };
  });

  const measured = scenarios.filter((scenario) => scenario.reasoningRecall !== null);

  return {
    version: 2,
    repo: input.chaosmap.repo.name,
    commitSha: input.chaosmap.repo.commitSha,
    topK,
    groundTruth: {
      method: input.expected.provenance.method,
      reviewed: input.expected.provenance.reviewed,
      note: input.expected.provenance.note,
    },
    scenarios,
    summary: {
      scenarios: scenarios.length,
      measuredScenarios: measured.length,
      avgRetrievalRecall: average(scenarios.map((scenario) => scenario.retrievalRecall)) ?? 0,
      avgReasoningRecall:
        average(
          measured
            .map((scenario) => scenario.reasoningRecall)
            .filter((value): value is number => value !== null),
        ) ?? null,
      avgRetrievalLineRecall:
        average(scenarios.map((scenario) => scenario.retrievalLineRecall)) ?? 0,
      avgReasoningLineRecall:
        average(
          scenarios
            .map((scenario) => scenario.reasoningLineRecall)
            .filter((value): value is number => value !== null),
        ) ?? null,
      avgCausalSupport:
        average(
          scenarios
            .map((scenario) => scenario.causalSupport)
            .filter((value): value is number => value !== null),
        ) ?? null,
    },
  };
}
