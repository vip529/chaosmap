import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import MiniSearch from "minisearch";
import {
  parsePackedSnapshot,
  runBench,
  type BenchExpectedFile,
  type BenchScenarioResult,
} from "../packages/core/src/bench.ts";

const expected = JSON.parse(fs.readFileSync("bench/expected.json", "utf8")) as BenchExpectedFile;

const historical: Record<string, string> = {
  "duplicate-webhook": ".chaosmap/scoped-dec14/duplicate-webhook",
  "redis-down": ".chaosmap/launch-dec14/redis-down",
  "db-timeout": ".chaosmap/launch-dec14/db-timeout",
};

interface Simulation {
  chaosmapCommit: string;
  trigger: { input: string; startNode?: string };
  hops: Array<{ hop: number; predecessors?: number[]; nodeId: string; ref: { file: string; startLine: number; endLine: number } }>;
}

interface Summary {
  attempts?: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}

interface Ref {
  file: string;
  startLine: number;
  endLine: number;
}

function read<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function packedSnapshot(dir: string): string {
  const packed = path.join(dir, "packed");
  const file = fs.readdirSync(packed).find((name) => name.endsWith(".txt"));
  if (!file) throw new Error(`no packed snapshot in ${packed}`);
  return fs.readFileSync(path.join(packed, file), "utf8");
}

function overlaps(a: Ref, b: Ref): boolean {
  return a.file === b.file && a.startLine <= b.endLine && b.startLine <= a.endLine;
}

function independentRetrieval(
  snapshot: string,
  query: string,
  expectedRefs: Ref[],
  topK: number,
): number {
  const chunks: Array<Ref & { id: string; text: string }> = [];
  for (const section of parsePackedSnapshot(snapshot)) {
    const lines = section.text.split("\n");
    for (let index = 0; index < lines.length; index += 40) {
      const text = lines.slice(index, index + 40).join("\n");
      if (!text.trim()) continue;
      chunks.push({
        id: `${section.file}#${index}`,
        file: section.file,
        text,
        startLine: index + 1,
        endLine: Math.min(index + 40, lines.length),
      });
    }
  }
  const index = new MiniSearch({
    fields: ["text", "file"],
    storeFields: ["file", "startLine", "endLine"],
    idField: "id",
  });
  index.addAll(chunks);
  const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
  const hits = index
    .search(query, { boost: { file: 2 }, fuzzy: 0.1, prefix: true })
    .slice(0, topK);
  const hitRefs = hits.map((hit) => byId.get(String(hit.id))).filter((hit): hit is Ref & { id: string; text: string } => hit !== undefined);
  return expectedRefs.filter((ref) => hitRefs.some((hit) => overlaps(hit, ref))).length / expectedRefs.length;
}

type CombinedRow = BenchScenarioResult & {
  source: string;
  sourceKind: "fresh" | "historical";
  triggerMatchesScenario: boolean;
  independentRetrievalLineRecall: number;
  usage?: Summary["usage"];
  attempts?: number;
};

const combined: CombinedRow[] = [];
const runDir = process.argv[2];

for (const scenario of expected.scenarios) {
  const finalDir = path.join(runDir ?? ".chaosmap/final-dec14", scenario.id);
  const fresh = fs.existsSync(path.join(finalDir, "simulation.json"));
  const source = fresh ? finalDir : runDir ? undefined : historical[scenario.id];
  if (!source) {
    console.log(`pending     ${scenario.id}`);
    continue;
  }

  const simulation = read<Simulation>(path.join(source, "simulation.json"));
  if (simulation.chaosmapCommit !== expected.commitSha) {
    console.log(`excluded    ${scenario.id}: commit ${simulation.chaosmapCommit.slice(0, 7)} does not match ${expected.commitSha.slice(0, 7)}`);
    continue;
  }
  const startNode = simulation.hops[0]?.nodeId;
  if (scenario.startNode && startNode !== scenario.startNode) {
    console.log(`excluded    ${scenario.id}: start node ${startNode} does not match ${scenario.startNode}`);
    continue;
  }

  const sourceKind = fresh ? "fresh" : "historical";
  const triggerMatchesScenario = simulation.trigger.input === scenario.trigger;
  if (runDir && !triggerMatchesScenario) throw new Error(`Mismatched trigger for ${scenario.id}`);
  const graphPath = fs.existsSync(path.join(source, "chaosmap.json"))
    ? path.join(source, "chaosmap.json")
    : ".chaosmap/dub/chaosmap.json";
  const snapshot = packedSnapshot(source);
  const summary = fs.existsSync(path.join(source, "simulate.summary.json"))
    ? read<Summary>(path.join(source, "simulate.summary.json"))
    : {};
  const verifyPath = path.join(source, "verify.json");
  const verify = fs.existsSync(verifyPath) ? read<{ status?: string }>(verifyPath) : null;

  const result = runBench({
    chaosmap: read(graphPath),
    snapshot,
    expected: { ...expected, scenarios: [scenario] },
    modelRefsByScenario: { [scenario.id]: simulation.hops.map((hop) => hop.ref) },
    modelHopsByScenario: { [scenario.id]: simulation.hops },
    testStatusByScenario: {
      [scenario.id]: verify?.status === "TEST_VERIFIED" ? "verified" : verify ? "unverified" : "pending",
    },
    topK: 12,
  });

  const row = result.scenarios[0];
  if (!row) continue;

  const query = scenario.query ?? `${scenario.trigger}${scenario.startNode ? ` Start at ${scenario.startNode}.` : ""}`;
  const independent = independentRetrieval(snapshot, query, scenario.expected, 12);
  assert.equal(
    Math.round(independent * 1000),
    Math.round(row.retrievalLineRecall * 1000),
    `${scenario.id}: independent retrieval does not match runBench`,
  );

  combined.push({
    ...row,
    source,
    sourceKind,
    triggerMatchesScenario,
    independentRetrievalLineRecall: independent,
    ...(summary.usage ? { usage: summary.usage } : {}),
    ...(summary.attempts ? { attempts: summary.attempts } : {}),
  });
  console.log(
    `${scenario.id.padEnd(18)} ${sourceKind} ${source}\n  retrieval lines ${row.retrievalLineRecall.toFixed(2)} (independent ${independent.toFixed(2)}) | model lines ${row.reasoningLineRecall?.toFixed(2) ?? "pending"} | causal ${row.causalSupport?.toFixed(2) ?? "pending"} | guard reach ${row.guardReach?.toFixed(2) ?? "pending"} | test ${row.testVerification} | trigger match ${triggerMatchesScenario}`,
  );
}

function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function summarize(rows: CombinedRow[]) {
  const measured = rows.filter((row) => row.reasoningLineRecall !== null);
  return {
    scenarios: rows.length,
    measured: measured.length,
    retrievalLineRecall: mean(rows.map((row) => row.retrievalLineRecall)),
    modelLineRecall: mean(measured.map((row) => row.reasoningLineRecall ?? 0)),
    causalSupport: mean(measured.flatMap(row => row.causalSupport === null ? [] : [row.causalSupport])),
    guardReach: mean(measured.flatMap(row => row.guardReach === null ? [] : [row.guardReach])),
    promptTokens: rows.reduce((sum, row) => sum + (row.usage?.promptTokens ?? 0), 0),
    completionTokens: rows.reduce((sum, row) => sum + (row.usage?.completionTokens ?? 0), 0),
  };
}

const output = {
  note: "Saved runs re-scored with the current expectations. Model output is not ground truth. Ground truth is pending owner review.",
  commitSha: expected.commitSha,
  generatedAt: new Date().toISOString(),
  scenarios: combined,
  summary: {
    fresh: summarize(combined.filter((row) => row.sourceKind === "fresh")),
    historical: summarize(combined.filter((row) => row.sourceKind === "historical")),
    all: summarize(combined),
  },
};

const outputPath = path.join(runDir ?? "bench", "results-combined.json");
fs.writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`summary     ${JSON.stringify(output.summary)}`);
console.log("wrote", outputPath);
