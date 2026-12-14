import chaosmapRaw from "../../../replay/dub/chaosmap.json";
import benchmarkRaw from "../../../replay/dub/benchmark.json";
import evidenceRaw from "../../../replay/dub/evidence.json";
import manifestRaw from "../../../replay/dub/manifest.json";
import simulationRaw from "../../../replay/dub/simulation.json";
import type {
  BenchResult,
  GraphEdge,
  GraphNode,
  GraphView,
  Hop,
  NodeType,
  Severity,
} from "./types";

const NODE_TYPES: NodeType[] = [
  "client",
  "api_route",
  "middleware",
  "auth_guard",
  "worker",
  "queue",
  "database",
  "table",
  "cache",
  "webhook",
  "external_service",
];

const SEVERITIES: Severity[] = ["HARD_CRASH", "SILENT_CORRUPTION", "GRACEFUL_DEGRADE"];

function toNodeType(value: string): NodeType {
  const match = NODE_TYPES.find((type) => type === value);
  if (!match) throw new Error(`unknown node type in replay: ${value}`);
  return match;
}

function toSeverity(value: string): Severity {
  const match = SEVERITIES.find((severity) => severity === value);
  if (!match) throw new Error(`unknown severity in replay: ${value}`);
  return match;
}

function toModelStatus(value: string): "measured" | "pending" {
  if (value === "measured" || value === "pending") return value;
  throw new Error(`unknown model status in replay: ${value}`);
}

export const REPLAY_MANIFEST = manifestRaw;

export const REPLAY_GRAPH: GraphView = {
  repo: {
    name: chaosmapRaw.repo.name,
    commitSha: chaosmapRaw.repo.commitSha,
  },
  nodes: chaosmapRaw.nodes.map(
    (node): GraphNode => ({
      id: node.id,
      type: toNodeType(node.type),
      name: node.name,
      ref: {
        file: node.ref.file,
        startLine: node.ref.startLine,
        endLine: node.ref.endLine,
      },
    }),
  ),
  edges: chaosmapRaw.edges.map(
    (edge): GraphEdge => ({
      id: edge.id,
      from: edge.from,
      to: edge.to,
      kind: edge.kind,
    }),
  ),
};

interface ReplayHop {
  hop: number;
  nodeId: string;
  severity: string;
  mechanism: string;
  ref: { file: string; startLine: number; endLine: number };
  effect?: string;
  guardCondition?: string;
  predecessors?: number[];
  branch?: string;
  terminal?: boolean;
}

const replayHops: ReplayHop[] = simulationRaw.hops;

export const REPLAY_HOPS: Hop[] = replayHops.map((hop) => ({
  hop: hop.hop,
  nodeId: hop.nodeId,
  severity: toSeverity(hop.severity),
  mechanism: hop.mechanism,
  ...(hop.effect ? { effect: hop.effect } : {}),
  ...(hop.guardCondition ? { guardCondition: hop.guardCondition } : {}),
  ...(hop.predecessors ? { predecessors: hop.predecessors } : {}),
  ...(hop.branch ? { branch: hop.branch } : {}),
  ...(hop.terminal ? { terminal: hop.terminal } : {}),
  ref: {
    file: hop.ref.file,
    startLine: hop.ref.startLine,
    endLine: hop.ref.endLine,
  },
}));

export const REPLAY_TEST_CODE: string | null = simulationRaw.regressionTest?.code ?? null;

export const REPLAY_BENCH: BenchResult = {
  ...benchmarkRaw,
  scenarios: benchmarkRaw.scenarios.map((scenario) => ({
    ...scenario,
    modelStatus: toModelStatus(scenario.modelStatus),
  })),
};

export const REPLAY_EVIDENCE: Record<string, string> = Object.fromEntries(
  evidenceRaw.hops
    .filter((hop) => typeof hop.excerpt === "string")
    .map((hop) => [hop.nodeId, hop.excerpt]),
);
