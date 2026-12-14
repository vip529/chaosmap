import { predecessorsOf } from "../../../packages/core/src/cascade";
import type { Hop } from "./types";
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

export function layoutPath(count: number): Array<{ x: number; y: number }> {
  return Array.from({ length: count }, (_, index) => ({
    x: (Math.floor(index / 4) % 2 ? 3 - (index % 4) : index % 4) * 290,
    y: Math.floor(index / 4) * 240,
  }));
}

export function layoutGraph(graph: { nodes: GraphNode[] }): PositionedNode[] {
  const counts = [0, 0, 0, 0];
  return graph.nodes.map((node) => {
    const lane = laneOf(node.type);
    const index = counts[lane] ?? 0;
    counts[lane] = index + 1;
    return {
      node,
      position: { x: 40 + lane * 330, y: 40 + index * 150 },
    };
  });
}

export function layoutCascade(hops: Pick<Hop, "hop" | "predecessors">[]) {
  const parents = predecessorsOf(hops);
  const branched = parents.some((list, i) => list.length > 1 || (i > 0 && list[0] !== hops[i - 1]?.hop));
  if (!branched) return { parents, branched, positions: layoutPath(hops.length) };
  const depths = new Map<number, number>();
  const widths = new Map<number, number>();
  const cells = hops.map((hop, i) => {
    const depth = Math.max(0, ...(parents[i] ?? []).map(n => (depths.get(n) ?? 0) + 1));
    depths.set(hop.hop, depth);
    const lane = widths.get(depth) ?? 0;
    widths.set(depth, lane + 1);
    return { depth, lane };
  });
  const widest = Math.max(...widths.values());
  const positions = cells.map(({ depth, lane }) => ({
    x: depth * 310, y: (lane + (widest - (widths.get(depth) ?? 1)) / 2) * 210,
  }));
  return { parents, branched, positions };
}
