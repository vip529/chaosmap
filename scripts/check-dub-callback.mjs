// Exercise the pinned callback and counter in memory. No database, delivery or email service.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve("fixtures/repos/dub");
const sha = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(sha, "d491d094ff6d0285916338ce9df27a21690df4e8");
const web = file => pathToFileURL(resolve(root, "apps/web", file)).href;
const real = new Map([
  ["@/lib/webhook/constants", web("lib/webhook/constants.ts")],
  ["./constants", web("lib/webhook/constants.ts")],
  ["@/lib/webhook/failure", web("lib/webhook/failure.ts")],
]);
const mocks = new Map([
  ["@prisma/client", "export const Webhook = null"],
  ["@/lib/prisma", "export const prisma = globalThis.fixture.prisma"],
  ["@/lib/tinybird/record-webhook-event", "export const recordWebhookEvent = globalThis.fixture.record"],
  ["@/lib/cron/verify-qstash", "export const verifyQstashSignature = async () => {}"],
  ["@/lib/zod/schemas/webhooks", "export const webhookCallbackSchema = { parse: value => value }"],
  ["@dub/utils", "export const getSearchParams = url => Object.fromEntries(new URL(url).searchParams)"],
  ["@dub/email", "export const sendEmail = () => { throw Error('unexpected email') }"],
  ["@dub/email/templates/webhook-disabled", "export default null"],
  ["@dub/email/templates/webhook-failed", "export default null"],
  ["./click-webhook-workspaces", "export const syncWorkspaceWebhookStatus = () => {}"],
]);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (real.has(id)) return { shortCircuit: true, url: real.get(id) };
    if (mocks.has(id)) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mocks.get(id)) };
    return next(id, context);
  },
});

let failures;
const records = [];
globalThis.fixture = {
  record: async event => records.push(event),
  prisma: { webhook: {
    findUnique: async () => ({ id: "demo", consecutiveFailures: failures }),
    update: async ({ data }) => {
      failures = data.consecutiveFailures === 0 ? 0 : failures + data.consecutiveFailures.increment;
      return { consecutiveFailures: failures, disabledAt: null };
    },
  } },
};
try {
  const { POST } = await import(web("app/api/webhooks/callback/route.ts"));
  for (const [statuses, expected] of [[[200, 200], 0], [[500, 500], 2], [[500, 200], 0], [[200, 500], 1]]) {
    failures = 0;
    records.length = 0;
    for (const [i, status] of statuses.entries()) {
      const req = new Request("https://example.invalid/?webhookId=demo&eventId=same&event=link.clicked", {
        method: "POST",
        body: JSON.stringify({ status, sourceMessageId: String(i), body: "", sourceBody: "", url: "https://example.invalid" }),
      });
      assert.equal((await POST(req)).status, 200);
    }
    assert.deepEqual(records.map(r => r.event_id), ["same", "same"]);
    assert.equal(failures, expected);
    console.log(statuses, "records", records.length, "consecutive failures", failures);
  }
} finally {
  hooks.deregister();
  delete globalThis.fixture;
}
