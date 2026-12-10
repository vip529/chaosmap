import type { GraphView, Hop, Snippet } from "./types";

export const FAULTS = ["duplicate-webhook", "redis-down", "db-timeout", "null-auth-header"] as const;

export const MOCK_GRAPH: GraphView = {
  repo: { name: "dub", commitSha: "d491d09" },
  nodes: [
    {
      id: "client:dashboard",
      type: "client",
      name: "Dashboard client",
      ref: { file: "apps/web/app/app.dub.co/(dashboard)/links/page.tsx", startLine: 18, endLine: 44 },
    },
    {
      id: "guard:workspace",
      type: "auth_guard",
      name: "Workspace guard",
      ref: { file: "apps/web/lib/auth/workspace.ts", startLine: 12, endLine: 38 },
    },
    {
      id: "middleware:rate-limit",
      type: "middleware",
      name: "Rate limiter",
      ref: { file: "apps/web/middleware.ts", startLine: 6, endLine: 29 },
    },
    {
      id: "api:links",
      type: "api_route",
      name: "POST /api/links",
      ref: { file: "apps/web/app/api/links/route.ts", startLine: 21, endLine: 88 },
    },
    {
      id: "webhook:stripe",
      type: "webhook",
      name: "Stripe webhook",
      ref: { file: "apps/web/app/api/webhooks/stripe/route.ts", startLine: 14, endLine: 96 },
    },
    {
      id: "queue:webhook-events",
      type: "queue",
      name: "webhook-events",
      ref: { file: "apps/web/lib/upstash/queues.ts", startLine: 8, endLine: 31 },
    },
    {
      id: "queue:link-clicks",
      type: "queue",
      name: "link-clicks",
      ref: { file: "apps/web/lib/upstash/queues.ts", startLine: 33, endLine: 52 },
    },
    {
      id: "worker:usage",
      type: "worker",
      name: "Usage worker",
      ref: { file: "apps/web/lib/upstash/workflows/usage.ts", startLine: 11, endLine: 74 },
    },
    {
      id: "cache:redis",
      type: "cache",
      name: "Redis",
      ref: { file: "apps/web/lib/upstash/redis.ts", startLine: 4, endLine: 22 },
    },
    {
      id: "db:mysql",
      type: "database",
      name: "PlanetScale MySQL",
      ref: { file: "apps/web/lib/prisma.ts", startLine: 1, endLine: 18 },
    },
    {
      id: "table:link",
      type: "table",
      name: "Link",
      ref: { file: "apps/web/prisma/schema/link.prisma", startLine: 1, endLine: 42 },
    },
    {
      id: "ext:tinybird",
      type: "external_service",
      name: "Tinybird events",
      ref: { file: "apps/web/lib/tinybird/index.ts", startLine: 9, endLine: 47 },
    },
    {
      id: "ext:stripe",
      type: "external_service",
      name: "Stripe",
      ref: { file: "apps/web/lib/stripe/index.ts", startLine: 3, endLine: 26 },
    },
  ],
  edges: [
    { id: "e1", from: "client:dashboard", to: "api:links", kind: "http" },
    { id: "e2", from: "api:links", to: "guard:workspace", kind: "guards" },
    { id: "e3", from: "api:links", to: "middleware:rate-limit", kind: "calls" },
    { id: "e4", from: "api:links", to: "table:link", kind: "writes" },
    { id: "e5", from: "api:links", to: "cache:redis", kind: "writes" },
    { id: "e6", from: "api:links", to: "queue:link-clicks", kind: "publishes" },
    { id: "e7", from: "queue:link-clicks", to: "worker:usage", kind: "consumes" },
    { id: "e8", from: "worker:usage", to: "ext:tinybird", kind: "calls" },
    { id: "e9", from: "worker:usage", to: "db:mysql", kind: "queries" },
    { id: "e10", from: "ext:stripe", to: "webhook:stripe", kind: "webhook_in" },
    { id: "e11", from: "webhook:stripe", to: "queue:webhook-events", kind: "publishes" },
    { id: "e12", from: "queue:webhook-events", to: "worker:usage", kind: "consumes" },
    { id: "e13", from: "webhook:stripe", to: "db:mysql", kind: "writes" },
  ],
};

export const MOCK_CASCADE: Hop[] = [
  {
    hop: 1,
    nodeId: "webhook:stripe",
    severity: "SILENT_CORRUPTION",
    mechanism: "The webhook handler trusts the event body and processes the same event twice.",
  },
  {
    hop: 2,
    nodeId: "queue:webhook-events",
    severity: "SILENT_CORRUPTION",
    mechanism: "The duplicate event is enqueued again because the job has no idempotency key.",
  },
  {
    hop: 3,
    nodeId: "worker:usage",
    severity: "HARD_CRASH",
    mechanism: "The worker increments usage twice and throws when the balance goes negative.",
  },
  {
    hop: 4,
    nodeId: "ext:tinybird",
    severity: "GRACEFUL_DEGRADE",
    mechanism: "Event ingestion retries with backoff and drops the batch after the queue drains.",
  },
];

export const MOCK_SNIPPETS: Record<string, Snippet> = {
  "webhook:stripe": {
    mechanism: "No signature replay window and no event-id dedupe before dispatch.",
    code: `export async function POST(req: Request) {
  const event = await stripe.webhooks.constructEvent(
    await req.text(),
    req.headers.get("stripe-signature") ?? "",
    process.env.STRIPE_WEBHOOK_SECRET ?? "",
  );

  await queue.publish("webhook-events", event);
  return new Response("ok");
}`,
  },
  "queue:webhook-events": {
    mechanism: "The publish path has no idempotency key, so retries enqueue copies.",
    code: `await q.publish({
  topic: "webhook-events",
  payload: event,
});`,
  },
  "worker:usage": {
    mechanism: "The worker assumes one event per billing period and throws on negative balance.",
    code: `const usage = await redis.incrby(\`usage:\${workspaceId}\`, cost);
if (usage > plan.limit) {
  throw new UsageLimitError(workspaceId, usage);
}`,
  },
  "ext:tinybird": {
    mechanism: "The ingest client retries twice, then drops the batch and logs a warning.",
    code: `await tinybird.events.publish(batch).catch((error) => {
  console.warn("dropping batch", error);
});`,
  },
};
