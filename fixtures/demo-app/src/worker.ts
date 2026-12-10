import { drain } from "./queue";
import { getWorkspace, recordUsage } from "./store";

export class UsageLimitError extends Error {}

export function processUsageEvents(): number {
  let processed = 0;
  for (const payload of drain("usage-events")) {
    const event = payload as { workspaceId: string; cost: number };
    const workspace = getWorkspace(event.workspaceId);
    const usage = recordUsage(event.workspaceId, event.cost);
    if (usage > workspace.limit) {
      throw new UsageLimitError(`usage limit exceeded for ${event.workspaceId}`);
    }
    processed += 1;
  }
  return processed;
}
