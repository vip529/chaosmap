import type { CascadeHop, ChaosMap, StepEvidence } from "./schemas";

export interface EvidenceOptions {
  citationsVerified: boolean;
  verifiedTestHops?: number[];
}

export function connectedTransitions(chaosmap: ChaosMap, hops: CascadeHop[]): boolean[] {
  const edges = new Set(chaosmap.edges.map((edge) => `${edge.from}->${edge.to}`));
  return hops.map((hop, index) => {
    if (index === 0) return true;
    const previous = hops[index - 1];
    return previous ? edges.has(`${previous.nodeId}->${hop.nodeId}`) : false;
  });
}

export function evidenceForHops(
  chaosmap: ChaosMap,
  hops: CascadeHop[],
  options: EvidenceOptions,
): StepEvidence[] {
  const connected = connectedTransitions(chaosmap, hops);
  return hops.map((hop, index) => {
    const reasons: string[] = [];
    reasons.push(
      index === 0
        ? "entry step of the saved path"
        : connected[index]
          ? "connected to the previous step by a directed graph edge"
          : "no directed graph edge from the previous step",
    );
    if (options.citationsVerified) {
      reasons.push("cited file and line range checked against the checkout");
    }
    if (options.verifiedTestHops?.includes(hop.hop)) {
      return {
        hop: hop.hop,
        state: "experimentally_verified",
        reasons: [...reasons, "regression test reproduced the expected failure"],
      };
    }
    if (options.citationsVerified && connected[index]) {
      return { hop: hop.hop, state: "source_supported", reasons };
    }
    return { hop: hop.hop, state: "predicted", reasons };
  });
}
