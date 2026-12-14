export interface FaultOption {
  id: string;
  supported: boolean;
  reason?: string;
}

export const FAULTS: FaultOption[] = [
  { id: "duplicate-webhook", supported: true },
  { id: "redis-down", supported: false, reason: "No saved cascade for this fault" },
  { id: "db-timeout", supported: false, reason: "No saved cascade for this fault" },
  { id: "null-auth-header", supported: false, reason: "No saved cascade for this fault" },
];
