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
