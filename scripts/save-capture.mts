import fs from "node:fs";
import path from "node:path";
import {
  buildSimulatePrompt,
  ChaosMapSchema,
  packRepository,
  SimulationResultSchema,
} from "../packages/core/src/index.ts";

const captureDir = ".chaosmap/capture-dec13/db-timeout";
const root = "fixtures/repos/dub";
const mapDir = ".chaosmap/dub";

const chaosmap = ChaosMapSchema.parse(
  JSON.parse(fs.readFileSync(path.join(mapDir, "chaosmap.json"), "utf8")),
);
const simulation = SimulationResultSchema.parse(
  JSON.parse(fs.readFileSync(path.join(captureDir, "simulation.json"), "utf8")),
);
const pack = await packRepository({ root, outDir: mapDir });
const messages = buildSimulatePrompt(pack, chaosmap, simulation.trigger);

fs.writeFileSync(
  path.join(captureDir, "simulate.prompt.json"),
  `${JSON.stringify({ model: "subq-savant-1.4", messages }, null, 2)}\n`,
);

const summary = JSON.parse(
  fs.readFileSync(path.join(captureDir, "simulate.summary.json"), "utf8"),
) as { attempts: number; usage: { promptTokens: number; completionTokens: number; totalTokens: number } };

const metadata = {
  capture: "bounded-live-capture",
  scenario: "db-timeout",
  repo: { name: "dub", commitSha: chaosmap.repo.commitSha },
  model: "subq-savant-1.4",
  endpoint: "https://api.subq.ai/v1",
  startedAtApprox: "2026-12-13T23:31:00-08:00",
  finishedAt: "2026-12-13T23:34:49-08:00",
  timingNote: "finish derived from file mtime (IST) converted to America/Los_Angeles; start approximated at launch",
  maxRepairAttempts: 0,
  attempts: summary.attempts,
  requests: summary.attempts,
  usage: summary.usage,
  cache: { packedSnapshot: pack.cached, packedSnapshotPath: pack.snapshotPath },
  packedEstimatedTokens: pack.estTokens,
  savedFiles: [
    "simulate.prompt.json",
    "simulate.attempt-1.raw.txt",
    "simulation.json",
    "simulate.summary.json",
    "db-timeout.log",
  ],
  secrets: "none stored; the API key is read from .env by the client only",
};

fs.writeFileSync(
  path.join(captureDir, "capture.metadata.json"),
  `${JSON.stringify(metadata, null, 2)}\n`,
);

console.log(`saved prompt and metadata to ${captureDir}`);
console.log(`cache hit: ${pack.cached}, prompt tokens: ${pack.estTokens}`);
