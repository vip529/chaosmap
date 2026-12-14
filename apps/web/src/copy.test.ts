import { describe, expect, it } from "vitest";
import {
  DUPLICATE_WEBHOOK_CONSEQUENCES,
  DUPLICATE_WEBHOOK_NODE_IDS,
  scenarioConsequences,
  stepConsequence,
} from "./copy";
import type { Hop } from "./types";

const hops: Hop[] = DUPLICATE_WEBHOOK_NODE_IDS.map((nodeId, index) => ({
  hop: index + 1,
  nodeId,
  severity: "SILENT_CORRUPTION",
  mechanism: `raw mechanism ${index + 1}`,
}));

describe("scenario copy", () => {
  it("is used only for the recorded duplicate-webhook path", () => {
    expect(scenarioConsequences(hops, "duplicate-webhook")).toBe(
      DUPLICATE_WEBHOOK_CONSEQUENCES,
    );
    expect(scenarioConsequences(hops, "redis-down")).toBeNull();
    expect(scenarioConsequences(hops, "db-timeout")).toBeNull();
  });

  it("is not used for a different or partial path", () => {
    expect(scenarioConsequences([...hops].reverse(), "duplicate-webhook")).toBeNull();
    expect(scenarioConsequences(hops.slice(0, 3), "duplicate-webhook")).toBeNull();
    expect(
      scenarioConsequences(
        hops.map((hop, index) => (index === 2 ? { ...hop, nodeId: "table:Other" } : hop)),
        "duplicate-webhook",
      ),
    ).toBeNull();
  });

  it("falls back to the recorded mechanism outside the scenario", () => {
    expect(stepConsequence(hops[2] as Hop, scenarioConsequences(hops, "duplicate-webhook"))).toBe(
      "A failed delivery could count twice.",
    );
    expect(stepConsequence(hops[2] as Hop, null)).toBe("raw mechanism 3");
  });

  it("keeps the consequences distinct", () => {
    expect(new Set(DUPLICATE_WEBHOOK_CONSEQUENCES).size).toBe(
      DUPLICATE_WEBHOOK_CONSEQUENCES.length,
    );
  });
});
