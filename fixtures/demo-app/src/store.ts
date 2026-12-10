export interface Workspace {
  id: string;
  usage: number;
  limit: number;
}

const workspaces = new Map<string, Workspace>([
  ["ws_1", { id: "ws_1", usage: 0, limit: 10 }],
]);

export function getWorkspace(id: string): Workspace {
  const workspace = workspaces.get(id);
  if (!workspace) throw new Error(`workspace not found: ${id}`);
  return workspace;
}

export function recordUsage(id: string, cost: number): number {
  const workspace = getWorkspace(id);
  workspace.usage += cost;
  return workspace.usage;
}

export function resetUsage(): void {
  for (const workspace of workspaces.values()) workspace.usage = 0;
}
