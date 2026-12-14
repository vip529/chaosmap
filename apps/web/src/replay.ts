import chaosmapRaw from "../../../replay/dub/chaosmap.json";
import benchmarkRaw from "../../../replay/dub/benchmark.json";
import evidenceRaw from "../../../replay/dub/evidence.json";
import manifestRaw from "../../../replay/dub/manifest.json";
import simulationRaw from "../../../replay/dub/simulation.json";
import dbTimeoutRaw from "../../../replay/dub/scenarios/db-timeout.json";
import redisDownRaw from "../../../replay/dub/scenarios/redis-down.json";
import { DUPLICATE_WEBHOOK_CONSEQUENCES } from "./copy";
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

function toHop(hop: ReplayHop): Hop {
  return {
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
  };
}

const replayHops: ReplayHop[] = simulationRaw.hops;

export const REPLAY_HOPS: Hop[] = replayHops.map(toHop);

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

export interface ReplayScenario {
  id: string;
  title: string;
  question: string;
  hops: Hop[];
  testCode: string | null;
  evidence: Record<string, string>;
  consequences: readonly string[];
  simulateTokens: number;
}

interface SavedScenario {
  id: string;
  title: string;
  question: string;
  consequences: string[];
  usage: { simulatePromptTokens: number };
  hops: ReplayHop[];
  regressionTest?: { code?: string };
  evidence: Record<string, string>;
}

function savedScenario(raw: SavedScenario): ReplayScenario {
  const hops = raw.hops.map(toHop);
  const evidence: Record<string, string> = {};
  for (const hop of hops) {
    const excerpt = raw.evidence[String(hop.hop)];
    if (excerpt) evidence[hop.nodeId] = excerpt;
  }
  return {
    id: raw.id,
    title: raw.title,
    question: raw.question,
    hops,
    testCode: raw.regressionTest?.code ?? null,
    evidence,
    consequences: raw.consequences,
    simulateTokens: raw.usage.simulatePromptTokens,
  };
}

export const REPLAY_MAP_TOKENS: number = manifestRaw.usage.map.promptTokens;

export const REPLAY_SCENARIOS: ReplayScenario[] = [
  {
    id: "duplicate-webhook",
    title: "Duplicate webhook",
    question: "What happens if the same event arrives twice?",
    hops: REPLAY_HOPS,
    testCode: REPLAY_TEST_CODE,
    evidence: REPLAY_EVIDENCE,
    consequences: DUPLICATE_WEBHOOK_CONSEQUENCES,
    simulateTokens: manifestRaw.usage.simulate.promptTokens,
  },
  savedScenario(dbTimeoutRaw),
  savedScenario(redisDownRaw),
];
