import type { CascadeHop } from "./schemas";

export function predecessorsOf(hops: readonly Pick<CascadeHop, "hop" | "predecessors">[]): number[][] {
  return hops.map((hop, index) => {
    if (hop.predecessors && hop.predecessors.length > 0) {
      return [...new Set(hop.predecessors)].sort((a, b) => a - b);
    }
    const previous = hops[index - 1];
    return previous ? [previous.hop] : [];
  });
}

export interface CascadeIssue {
  hop: number;
  kind: "unknown-predecessor" | "cycle" | "self-reference" | "duplicate-hop" | "out-of-order" | "terminal-parent";
  message: string;
}

export function validateCascade(hops: CascadeHop[]): CascadeIssue[] {
  const issues: CascadeIssue[] = [];
  const seen = new Set<number>();
  for (const hop of hops) {
    if (seen.has(hop.hop)) {
      issues.push({ hop: hop.hop, kind: "duplicate-hop", message: `hop ${hop.hop} appears more than once` });
    }
    seen.add(hop.hop);
  }

  const predecessors = predecessorsOf(hops);
  const numbers = new Set(hops.map((hop) => hop.hop));
  const terminal = new Set(hops.filter(hop => hop.terminal).map(hop => hop.hop));
  hops.forEach((hop, index) => {
    for (const predecessor of predecessors[index] ?? []) {
      if (predecessor === hop.hop) {
        issues.push({
          hop: hop.hop,
          kind: "self-reference",
          message: `hop ${hop.hop} lists itself as a predecessor`,
        });
      } else if (!numbers.has(predecessor)) {
        issues.push({
          hop: hop.hop,
          kind: "unknown-predecessor",
          message: `hop ${hop.hop} follows unknown hop ${predecessor}`,
        });
      } else if (predecessor > hop.hop) {
        issues.push({ hop: hop.hop, kind: "out-of-order", message: "Predecessors must occur before their effects" });
      } else if (terminal.has(predecessor)) {
        issues.push({ hop: hop.hop, kind: "terminal-parent", message: `Step ${predecessor} cannot be terminal with successors` });
      }
    }
  });

  const visiting = new Set<number>();
  const visited = new Set<number>();
  const byNumber = new Map(hops.map((hop, index) => [hop.hop, index]));

  function visit(hop: number): void {
    if (visiting.has(hop)) {
      issues.push({ hop, kind: "cycle", message: `hop ${hop} is part of a predecessor cycle` });
      return;
    }
    if (visited.has(hop)) return;
    visiting.add(hop);
    const index = byNumber.get(hop);
    for (const predecessor of index === undefined ? [] : predecessors[index] ?? []) {
      visit(predecessor);
    }
    visiting.delete(hop);
    visited.add(hop);
  }

  for (const hop of hops) visit(hop.hop);
  return issues;
}

export function siblingGroups(hops: CascadeHop[]): Array<{ common: number[]; hops: number[] }> {
  const predecessors = predecessorsOf(hops);
  const groups = new Map<string, number[]>();
  predecessors.forEach((list, index) => {
    if (list.length === 0) return;
    const key = list.join(",");
    const hop = hops[index];
    if (!hop) return;
    groups.set(key, [...(groups.get(key) ?? []), hop.hop]);
  });
  return [...groups.entries()]
    .filter(([, members]) => members.length > 1)
    .map(([key, members]) => ({ common: key.split(",").map(Number), hops: members }));
}
