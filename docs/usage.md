# Analyze a repository

From the ChaosMap root, run `npm ci` and set `SUBQ_API_KEY` in `.env`. Live commands send repository contents to SubQ and can incur charges. Only use code you have permission to share.

Replace `/path/to/repo` with a local Git checkout. Use the same output directory for both commands.

```bash
npm run map -- /path/to/repo --out .chaosmap/example
npm run simulate -- /path/to/repo --fault "An outbound customer webhook is delivered twice" --out .chaosmap/example
```

Inspect the predicted steps and proposed test in `.chaosmap/example/simulation.json`. The bundled web demo uses the Dub replay.

## Verify a prediction

Review the generated test and use an isolated, disposable environment. This command executes code without a sandbox.

```bash
npx tsx packages/cli/src/index.ts verify /path/to/repo --simulation .chaosmap/example/simulation.json
```

- `TEST_VERIFIED`: the test failed, and the output contains the `expectedFailure` string declared with the test.
- `UNEXPECTED_PASS`: the test passed, so the failure was not reproduced.
- `UNVERIFIED`: no expected failure declared, a different error, a timeout, or a process error. This path fails closed.

## Compare results

[Scenario expectations](../bench/expected.json) list files and line ranges chosen by hand for the pinned Dub revision. They still need independent review. Retrieval coverage measures which expected files appear in the top 12 BM25 matches. Reasoning coverage measures which appear in the predicted chain. Neither score establishes causality.

Only the duplicate webhook has a saved prediction. Redis and database failures are pending.

## Development checks

```bash
npm test
npm run typecheck
npm run build:web
```

## Run a scoped Dub scenario

Use the matching Dub revision and map. Choose `duplicate-webhook`, `redis-down` or `db-timeout`. Give each run a separate directory.

```bash
npm run simulate -- fixtures/repos/dub --graph .chaosmap/dub/chaosmap.json --scenario duplicate-webhook --out .chaosmap/outbound
npx tsx packages/cli/src/index.ts bench fixtures/repos/dub --graph .chaosmap/dub/chaosmap.json --out .chaosmap/outbound
```

Both methods receive the same scenario description and starting node. The simulator receives the source and graph as well. Old short-name simulations cannot be scored as scoped runs. For another repository, describe the affected workflow with `--fault` and choose a node from its map with `--start-node`.

The CLI also reports line overlap. A matching citation does not prove the proposed effect occurred.

### Check duplicate callback behavior

With the trusted pinned Dub checkout in `fixtures/repos/dub`, run `node scripts/check-dub-callback.mjs` on Node.js 24. It invokes the real callback and failure counter with in-memory dependencies. It checks four sequential pairs of status codes for one event ID. Two successful callbacks record two events with no failures. Two failed callbacks increment the counter twice. A success after a failure resets the counter. This test does not simulate queue delivery, database concurrency or automatic disablement.
