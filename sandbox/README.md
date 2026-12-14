# Generated test checks in a disposable Docker sandbox

## Environment

- Docker Engine 29.9.1 on Docker Desktop (overlayfs, 8 CPU).
- Base image `node:24-slim`, local image `chaosmap-vitest:node24`.
- Vitest pinned to 5.1.2, installed in a clean build step with no project or model code.
- Test execution: `--network none`, `--cap-drop ALL`, `--security-opt no-new-privileges`,
  `--user node` (uid 1000), `--memory 1g`, `--cpus 1`, `--pids-limit 256`, tmpfs for `/tmp`.
- No host repository mount. The payload is streamed in with `tar` and extracted as the
  nonroot user into `/tmp/work`. No Docker socket, no host secrets, no host HOME.

## What was run

The exact generated tests were extracted from the saved simulations and were not
modified:

| Scenario | Test file | Result |
| --- | --- | --- |
| duplicate-webhook | `apps/web/tests/webhooks/callback-duplicate-delivery.chaosmap.test.ts` | Ran, failed on intended assertion |
| redis-down | `apps/web/tests/metatags/metatags-redis-outage.chaosmap.test.ts` | Ran, failed on intended assertion |
| db-timeout | `tests/links/link-retention-transaction-timeout.chaosmap.test.ts` | Ran after a stub, intended assertion reached, declared text mismatch |

Controls in the same sandbox: a known passing test passed, and a known failing test
failed. The harness therefore distinguishes pass from fail.

## Classification

- `duplicate-webhook`: INTENDED_FAILURE_OBSERVED. The output contains the declared
  expected failure (`handleWebhookFailure` called 2 times, expected 1).
- `redis-down`: INTENDED_FAILURE_OBSERVED. The output contains the declared expected
  failure (`recordMetatags` rejection escaped `waitUntil`).
- `db-timeout`: INTENDED_BEHAVIOR_OBSERVED_DECLARED_TEXT_MISMATCH. The test reached the
  `linkCacheDeleteMany` assertion and failed because the mock was called 0 times, but
  the mock has no name so Vitest printed `vi.fn()` instead of `linkCacheDeleteMany`.
  Strict assertion-text matching therefore classifies it as unverified.

No loader failures remain in the final runs. The only one seen was the initial
`db-timeout` run missing `@/lib/storage/assert-safe-storage-key`, resolved with a stub
without changing the test.

## Stubs and why

Only external or infrastructure modules were stubbed. They are listed in
`sandbox/results.json` fields and in the assembled payload. Examples: `@vercel/functions`,
`@prisma/client`, `@dub/utils`, `zod/v4`, `he`, `node-html-parser`, and modules the tests
themselves mock. The mini HTML parser reproduces the subset used by the cited code.
These stubs mean the sandbox is not a complete Dub runtime, so results show test
behavior under mocks, not production behavior.

## Reproduce

The Dockerfile is in this directory. The payload was assembled from
`fixtures/repos/dub` and `.chaosmap/final-dec14/<scenario>/simulation.json`, then:

```bash
docker build -t chaosmap-vitest:node24 sandbox
docker run -d --name chaosmap-sandbox-<name> --network none --cap-drop ALL \
  --security-opt no-new-privileges --user node --memory 1g --cpus 1 \
  --pids-limit 256 --tmpfs /tmp:rw,size=256m chaosmap-vitest:node24 sleep infinity
tar --no-xattrs -C <payload> -cf - . | docker exec -i --user node <container> \
  sh -c 'mkdir -p /tmp/work && tar -xf - -C /tmp/work && ln -s /sandbox/node_modules /tmp/work/node_modules'
docker exec --user node -w /tmp/work -e CI=1 <container> \
  /sandbox/node_modules/.bin/vitest run <test path>
docker rm -f <container>
```

All containers created for this check were removed. Logs are in
`.chaosmap/sandbox/results/` (local, untracked). Results are recorded in
`sandbox/results.json`.

## December 14 separate test generation

The new database trace produced a standalone test. The initial draft reached the missed cleanup but declared the assertion code as its expected message, which Vitest did not print. A second draft used an explicit Vitest failure message. Both drafts used only the traced files and configuration as source context.

The second draft ran unchanged in the network-disabled Docker image above, with Dub's pinned `bulkDeleteLinks` and `chunk` implementations. External services were mocked. A separate control confirmed two transaction calls, one completed delete and counter update, the expected second-batch timeout, and no cache eviction. The generated test failed on the declared assertion that cache entries for the first 100 links should be evicted. The verifier returned `TEST_VERIFIED`. This reproduces the missed cleanup under mocks. It does not establish production behavior or validate every predicted step.
