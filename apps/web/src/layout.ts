import type { GraphNode } from "./types";

export function laneOf(type: GraphNode["type"]): number {
  switch (type) {
    case "client":
      return 0;
    case "api_route":
    case "middleware":
    case "auth_guard":
    case "webhook":
      return 1;
    case "queue":
    case "worker":
      return 2;
    default:
      return 3;
  }
}

export interface PositionedNode {
  node: GraphNode;
  position: { x: number; y: number };
}

export function layoutGraph(graph: { nodes: GraphNode[] }): PositionedNode[] {
  const counts = [0, 0, 0, 0];
  return graph.nodes.map((node) => {
    const lane = laneOf(node.type);
    const index = counts[lane] ?? 0;
    counts[lane] = index + 1;
    return {
      node,
      position: { x: 40 + lane * 330, y: 40 + index * 116 },
    };
  });
}
