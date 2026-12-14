import fs from "node:fs";
import path from "node:path";
import { runBench, type BenchExpectedFile, type BenchScenarioResult } from "../packages/core/src/bench.ts";

const expected = JSON.parse(fs.readFileSync("bench/expected.json", "utf8")) as BenchExpectedFile;

const historical: Record<string, string> = {
  "duplicate-webhook": ".chaosmap/scoped-dec14/duplicate-webhook",
  "redis-down": ".chaosmap/launch-dec14/redis-down",
  "db-timeout": ".chaosmap/launch-dec14/db-timeout",
};

function read<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

function packedSnapshot(dir: string): string {
  const packed = path.join(dir, "packed");
  const file = fs.readdirSync(packed).find((name) => name.endsWith(".txt"));
  if (!file) throw new Error(`no packed snapshot in ${packed}`);
  return fs.readFileSync(path.join(packed, file), "utf8");
}

interface Summary {
  attempts?: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  hops?: number;
}

const combined: Array<BenchScenarioResult & { source: string; usage: Summary["usage"]; attempts?: number }> = [];

for (const scenario of expected.scenarios) {
  const finalDir = `.chaosmap/final-dec14/${scenario.id}`;
  const source = fs.existsSync(path.join(finalDir, "simulation.json")) ? finalDir : historical[scenario.id];
  if (!source) {
    console.log(`pending     ${scenario.id}`);
    continue;
  }
  const simulation = read<{
    hops: Array<{ nodeId: string; ref: { file: string; startLine: number; endLine: number } }>;
    regressionTest?: { targetRef: { file: string; startLine: number; endLine: number } };
  }>(path.join(source, "simulation.json"));
  const graphPath = fs.existsSync(path.join(source, "chaosmap.json"))
    ? path.join(source, "chaosmap.json")
    : ".chaosmap/dub/chaosmap.json";
  const summary = fs.existsSync(path.join(source, "simulate.summary.json"))
    ? read<Summary>(path.join(source, "simulate.summary.json"))
    : {};
  const verifyPath = path.join(source, "verify.json");
  const verify = fs.existsSync(verifyPath) ? read<{ status?: string }>(verifyPath) : null;

  const result = runBench({
    chaosmap: JSON.parse(fs.readFileSync(graphPath, "utf8")),
    snapshot: packedSnapshot(source),
    expected: { ...expected, scenarios: [scenario] },
    modelRefsByScenario: { [scenario.id]: simulation.hops.map((hop) => hop.ref) },
    modelNodeIdsByScenario: { [scenario.id]: simulation.hops.map((hop) => hop.nodeId) },
    testStatusByScenario: {
      [scenario.id]:
        verify?.status === "TEST_VERIFIED" ? "verified" : verify ? "unverified" : "pending",
    },
    topK: 12,
  });

  const row = result.scenarios[0];
  if (!row) continue;
  combined.push({ ...row, source, usage: summary.usage, ...(summary.attempts ? { attempts: summary.attempts } : {}) });
  console.log(
    `${scenario.id.padEnd(18)} source ${source}\n  retrieval lines ${row.retrievalLineRecall.toFixed(2)} | model lines ${row.reasoningLineRecall?.toFixed(2) ?? "pending"} | causal ${row.causalSupport?.toFixed(2) ?? "pending"} | guards ${row.guardRecall?.toFixed(2) ?? "pending"} | test ${row.testVerification}`,
  );
}

const measured = combined.filter((row) => row.reasoningLineRecall !== null);
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const output = {
  note: "Historical saved runs, re-scored with the current expectations. Model output is not ground truth. Ground truth is pending owner review.",
  commitSha: expected.commitSha,
  generatedAt: new Date().toISOString(),
  scenarios: combined,
  summary: {
    scenarios: combined.length,
    measured: measured.length,
    retrievalLineRecall: mean(combined.map((row) => row.retrievalLineRecall)),
    modelLineRecall: measured.length ? mean(measured.map((row) => row.reasoningLineRecall ?? 0)) : null,
    causalSupport: measured.length
      ? mean(measured.map((row) => row.causalSupport ?? 0))
      : null,
    guardRecall: measured.length ? mean(measured.map((row) => row.guardRecall ?? 0)) : null,
    promptTokens: combined.reduce((sum, row) => sum + (row.usage?.promptTokens ?? 0), 0),
    completionTokens: combined.reduce((sum, row) => sum + (row.usage?.completionTokens ?? 0), 0),
  },
};

fs.writeFileSync("bench/results-combined.json", `${JSON.stringify(output, null, 2)}\n`);
console.log(`summary    ${JSON.stringify(output.summary)}`);
console.log("wrote bench/results-combined.json");
