import MiniSearch from "minisearch";
import type { CascadeHop, ChaosMap, SimulationResult } from "./schemas";

export interface BenchProbe {
  name: string;
  trigger: string;
  hops: CascadeHop[];
}

export interface BenchRow {
  probe: string;
  trigger: string;
  totalHops: number;
  ragCoveredHops: number[];
  missedHops: number[];
  hop1Covered: boolean;
  downstreamRecall: number;
  savantRecall: number;
  retrievedFiles: string[];
}

export interface BenchResult {
  repo: string;
  commitSha: string;
  topK: number;
  rows: BenchRow[];
  summary: {
    probes: number;
    hop1Recall: number;
    avgDownstreamRecall: number;
  };
}

export interface PackedSection {
  file: string;
  text: string;
}

interface Chunk {
  id: string;
  file: string;
  text: string;
}

const CHUNK_LINES = 40;

export function parsePackedSnapshot(snapshot: string): PackedSection[] {
  const sections: PackedSection[] = [];
  let current: { file: string; lines: string[] } | null = null;

  function flush(): void {
    if (!current) return;
    sections.push({ file: current.file, text: current.lines.join("\n") });
    current = null;
  }

  for (const line of snapshot.split("\n")) {
    const match = /^=== FILE: (.+) \(L\d+-L\d+\) ===$/.exec(line);
    if (match) {
      flush();
      current = { file: match[1] ?? "", lines: [] };
      continue;
    }
    if (!current) continue;
    current.lines.push(line.replace(/^\d+: ?/, ""));
  }
  flush();
  return sections;
}

function chunkSection(section: PackedSection): Chunk[] {
  const lines = section.text.split("\n");
  const chunks: Chunk[] = [];
  for (let index = 0; index < lines.length; index += CHUNK_LINES) {
    const text = lines.slice(index, index + CHUNK_LINES).join("\n");
    if (text.trim().length === 0) continue;
    chunks.push({ id: `${section.file}#${index}`, file: section.file, text });
  }
  return chunks;
}

export function probeFromSimulation(simulation: SimulationResult): BenchProbe {
  return {
    name: `${simulation.trigger.kind}: ${simulation.trigger.input}`,
    trigger: simulation.trigger.input,
    hops: simulation.hops,
  };
}

export interface BenchInput {
  chaosmap: ChaosMap;
  snapshot: string;
  probes: BenchProbe[];
  topK?: number;
}

export function runBench(input: BenchInput): BenchResult {
  const topK = input.topK ?? 12;
  const chunks = parsePackedSnapshot(input.snapshot).flatMap(chunkSection);

  const index = new MiniSearch<Chunk>({
    fields: ["text", "file"],
    storeFields: ["file"],
    idField: "id",
  });
  index.addAll(chunks);

  const rows: BenchRow[] = input.probes.map((probe) => {
    const firstHop = probe.hops[0];
    const query = [probe.trigger, firstHop?.nodeId ?? ""].join(" ");
    const results = index
      .search(query, {
        boost: { file: 2 },
        fuzzy: 0.1,
        prefix: true,
      })
      .slice(0, topK);
    const retrievedFiles = [...new Set(results.map((result) => String(result["file"])))];
    const fileSet = new Set(retrievedFiles);

    const ragCoveredHops: number[] = [];
    const missedHops: number[] = [];
    for (const hop of probe.hops) {
      if (fileSet.has(hop.ref.file)) {
        ragCoveredHops.push(hop.hop);
      } else {
        missedHops.push(hop.hop);
      }
    }

    const downstream = probe.hops.filter((hop) => hop.hop > 1);
    const downstreamCovered = downstream.filter((hop) => ragCoveredHops.includes(hop.hop)).length;
    const downstreamRecall = downstream.length === 0 ? 1 : downstreamCovered / downstream.length;

    return {
      probe: probe.name,
      trigger: probe.trigger,
      totalHops: probe.hops.length,
      ragCoveredHops,
      missedHops,
      hop1Covered: firstHop ? ragCoveredHops.includes(firstHop.hop) : false,
      downstreamRecall,
      savantRecall: 1,
      retrievedFiles,
    };
  });

  const hop1Recall =
    rows.length === 0 ? 0 : rows.filter((row) => row.hop1Covered).length / rows.length;
  const avgDownstreamRecall =
    rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + row.downstreamRecall, 0) / rows.length;

  return {
    repo: input.chaosmap.repo.name,
    commitSha: input.chaosmap.repo.commitSha,
    topK,
    rows,
    summary: { probes: rows.length, hop1Recall, avgDownstreamRecall },
  };
}
