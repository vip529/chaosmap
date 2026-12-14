import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.cwd();
const artifacts = join(root, ".chaosmap", "dub");
const dubRoot = join(root, "fixtures", "repos", "dub");
const outDir = join(root, "replay", "dub");

const graph = JSON.parse(await readFile(join(artifacts, "chaosmap.json"), "utf8"));
const simulation = JSON.parse(await readFile(join(artifacts, "simulation.json"), "utf8"));

graph.repo.root = ".";

const hops = [];
for (const hop of simulation.hops) {
  const restricted = hop.ref.file.includes("(ee)");
  const lines = restricted ? [] : (await readFile(join(dubRoot, hop.ref.file), "utf8")).split(/\r?\n/);
  const from = hop.ref.startLine;
  const to = restricted ? from : Math.min(hop.ref.endLine, from + 15, lines.length);
  const excerpt = restricted
    ? null
    : lines
        .slice(from - 1, to)
        .map((line, index) => `${from + index}: ${line}`)
        .join("\n");
  hops.push({
    hop: hop.hop,
    nodeId: hop.nodeId,
    file: hop.ref.file,
    startLine: from,
    endLine: to,
    excerpt,
    ...(restricted
      ? { note: "Source not reproduced: this file is under Dub's Commercial License." }
      : {}),
  });
}

const manifest = {
  schemaVersion: 1,
  kind: "offline-replay",
  label: "REPLAY",
  description:
    "Sanitized replay of a saved ChaosMap run on dub. No live model calls and no API key.",
  model: "subq-savant-1.4",
  repo: {
    name: "dub",
    commitSha: graph.repo.commitSha,
    url: "https://github.com/dubinc/dub",
    license: "AGPL-3.0, except directories marked (ee)",
  },
  requests: {
    map: { attempts: 2, repairs: 1, acceptedAttempt: 2 },
    simulate: { attempts: 1, repairs: 0, acceptedAttempt: 1 },
    total: 3,
  },
  usage: {
    map: { promptTokens: 4430309, completionTokens: 88965 },
    simulate: { promptTokens: 2235548, completionTokens: 30647 },
  },
  labels: {
    replay: "Saved model output replayed offline",
    mock: "Synthetic data, not a model run",
  },
  sanitization: [
    "absolute repository root replaced with '.'",
    "no API keys or environment values included",
    "source excerpts capped at 16 lines per hop",
    "no source excerpts from directories under Dub's Commercial License",
  ],
  uncertainty: [
    "Model output is not ground truth",
    "Benchmark expectations are curated from source inspection and require owner review",
  ],
  createdAt: "2026-12-14",
};

const evidence = {
  schemaVersion: 1,
  note: "Short source excerpts at the cited refs, for offline evidence display.",
  attribution: {
    repo: "dub",
    url: "https://github.com/dubinc/dub",
    license: "AGPL-3.0, except directories marked (ee)",
  },
  hops,
};

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "chaosmap.json"), `${JSON.stringify(graph, null, 2)}\n`);
await writeFile(join(outDir, "simulation.json"), `${JSON.stringify(simulation, null, 2)}\n`);
await writeFile(join(outDir, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
await writeFile(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

try {
  const benchmark = await readFile(join(artifacts, "benchmark.json"), "utf8");
  await writeFile(join(outDir, "benchmark.json"), benchmark);
} catch {
  console.log("no benchmark artifact yet");
}

console.log(`wrote replay artifacts to ${outDir}`);
