export type NodeType =
  | "client"
  | "api_route"
  | "middleware"
  | "auth_guard"
  | "worker"
  | "queue"
  | "database"
  | "table"
  | "cache"
  | "webhook"
  | "external_service";

export interface Ref {
  file: string;
  startLine: number;
  endLine: number;
}

export interface GraphNode {
  id: string;
  type: NodeType;
  name: string;
  ref: Ref;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  kind: string;
}

export interface GraphView {
  repo: { name: string; commitSha: string };
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type Severity = "HARD_CRASH" | "SILENT_CORRUPTION" | "GRACEFUL_DEGRADE";

export interface Hop {
  hop: number;
  nodeId: string;
  severity: Severity;
  effect?: string;
  guardCondition?: string;
  predecessors?: number[];
  branch?: string;
  terminal?: boolean;
  mechanism: string;
  ref?: Ref;
}

export interface BenchExpectedRow {
  file: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  reason: string;
  ragRetrieved: boolean;
  modelCited: boolean | null;
}

export interface BenchScenarioView {
  id: string;
  trigger: string;
  query: string;
  expected: BenchExpectedRow[];
  retrievalRecall: number;
  reasoningRecall: number | null;
  modelStatus: "measured" | "pending";
  retrievedFiles: string[];
}

export interface BenchResult {
  version: number;
  repo: string;
  commitSha: string;
  topK: number;
  groundTruth: {
    method: string;
    reviewed: boolean;
    note: string;
  };
  scenarios: BenchScenarioView[];
  summary: {
    scenarios: number;
    measuredScenarios: number;
    avgRetrievalRecall: number;
    avgReasoningRecall: number | null;
  };
}
