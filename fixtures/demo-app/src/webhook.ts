import { enqueue } from "./queue";

export interface StripeEvent {
  id: string;
  type: string;
  workspaceId: string;
  cost: number;
}

export function handleStripeEvent(event: StripeEvent): void {
  enqueue("usage-events", event);
}
