import type { Hop } from "./types";

export type Origin = "replay" | "live";

export const DUPLICATE_WEBHOOK_NODE_IDS = [
  "queue:qstash",
  "api:/webhooks/callback",
  "table:Webhook",
  "external:tinybird",
  "table:Project",
  "cache:upstash-redis",
  "worker:send-link-clicked-webhooks",
] as const;

export const DUPLICATE_WEBHOOK_CONSEQUENCES = [
  "A retried delivery becomes a second message.",
  "The callback treats it as a brand new event.",
  "A failed delivery could count twice.",
  "The same event is written to the log twice.",
  "Enough false failures can switch off a workspace's webhooks.",
  "Click events stop being queued.",
  "Queued clicks are dropped before delivery.",
] as const;

export function scenarioConsequences(
  hops: readonly { nodeId: string }[],
  faultId: string,
): readonly string[] | null {
  if (faultId !== "duplicate-webhook") return null;
  if (hops.length !== DUPLICATE_WEBHOOK_NODE_IDS.length) return null;
  const samePath = hops.every((hop, index) => hop.nodeId === DUPLICATE_WEBHOOK_NODE_IDS[index]);
  return samePath ? DUPLICATE_WEBHOOK_CONSEQUENCES : null;
}

export function stepConsequence(hop: Hop, consequences: readonly string[] | null): string {
  return consequences?.[hop.hop - 1] ?? hop.mechanism;
}
