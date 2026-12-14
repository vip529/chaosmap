import { describe, expect, it } from "vitest";
import {
  REPLAY_BENCH,
  REPLAY_EVIDENCE,
  REPLAY_GRAPH,
  REPLAY_HOPS,
  REPLAY_MANIFEST,
} from "./replay";

describe("offline replay", () => {
  it("labels itself as a replay and defines the mock label", () => {
    expect(REPLAY_MANIFEST.kind).toBe("offline-replay");
    expect(REPLAY_MANIFEST.label).toBe("REPLAY");
    expect(REPLAY_MANIFEST.labels.mock.length).toBeGreaterThan(0);
  });

  it("records the true request counts including repairs", () => {
    expect(REPLAY_MANIFEST.requests.map.attempts).toBe(2);
    expect(REPLAY_MANIFEST.requests.map.repairs).toBe(1);
    expect(REPLAY_MANIFEST.requests.simulate.attempts).toBe(1);
    expect(REPLAY_MANIFEST.requests.total).toBe(3);
  });

  it("keeps source evidence for every hop that may be reproduced", () => {
    expect(REPLAY_HOPS.length).toBeGreaterThan(0);
    for (const hop of REPLAY_HOPS) {
      if (hop.ref?.file.includes("(ee)")) {
        expect(REPLAY_EVIDENCE[hop.nodeId]).toBeUndefined();
      } else {
        expect(REPLAY_EVIDENCE[hop.nodeId]).toBeTruthy();
      }
    }
  });

  it("does not present model output or expectations as reviewed ground truth", () => {
    expect(REPLAY_BENCH.groundTruth.reviewed).toBe(false);
    expect(REPLAY_BENCH.summary.measuredScenarios).toBeLessThanOrEqual(
      REPLAY_BENCH.summary.scenarios,
    );
  });

  it("builds the graph from the saved run", () => {
    expect(REPLAY_GRAPH.repo.name).toBe("dub");
    expect(REPLAY_GRAPH.nodes.length).toBeGreaterThan(0);
  });
});
