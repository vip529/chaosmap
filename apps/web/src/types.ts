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
  mechanism: string;
  ref?: Ref;
}

export interface Snippet {
  mechanism: string;
  code: string;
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
