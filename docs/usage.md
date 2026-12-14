# Analyze a repository

From the ChaosMap root, run `npm ci` and set `SUBQ_API_KEY` in `.env`. Live commands send repository contents to SubQ and can incur charges. Only use code you have permission to share.

API errors are classified. 401 or 403 means the key was rejected. 402 means a billing or credit problem and stops immediately. 429 means rate limiting and is retried with backoff; it never implies a zero balance. Timeouts, network errors and 5xx downtime are retried with backoff too.

Replace `/path/to/repo` with a local Git checkout. Use the same output directory for both commands.

```bash
npm run map -- /path/to/repo --out .chaosmap/example
npm run simulate -- /path/to/repo --fault "An outbound customer webhook is delivered twice" --out .chaosmap/example
```

Inspect the predicted steps in `.chaosmap/example/simulation.json`. Mapping saves the static index as `dependencies.json`. Both commands use the index as a source navigation aid. The web app runs the same two steps for you: **Add a repository…** maps it and **What fails?** traces a failure. The bundled saved examples cover Dub. A run written to `.chaosmap/mine` from the command line also appears when you reload the page.

## Verify a prediction

To draft a test, run this optional Savant call. It reads the traced files and writes a separate copy of the simulation with a proposed test.

```bash
npx tsx packages/cli/src/index.ts generate-test /path/to/repo --simulation .chaosmap/example/simulation.json
```

Review the generated test first. By default `verify` refuses to execute generated tests on the host and reports `UNVERIFIED`: JavaScript network guards are not a real sandbox. An explicitly reviewed fixture test can be run with `--reviewed-fixture`; even then the command copies the repository into a disposable directory, replaces `HOME` and `TMPDIR`, excludes `.env` and other secret files, and requires a load control to pass. It is not a full sandbox, so only point it at code you trust.

```bash
npx tsx packages/cli/src/index.ts verify /path/to/repo --simulation .chaosmap/example/simulation.with-test.json
```

- `TEST_VERIFIED`: the test failed, and the output contains the `expectedFailure` string declared with the test. The load control must also have passed.
- `UNEXPECTED_PASS`: the test passed, so the failure was not reproduced.
- `UNVERIFIED`: no expected failure declared, a different error, a timeout, a failed control, or a process error. This path fails closed. Generated tests also land here by default because no OS sandbox is available.

## Compare results

[Scenario expectations](../bench/expected.json) list files and line ranges chosen by hand for the pinned Dub revision. They still need independent review. Retrieval coverage measures which expected files appear in the top 12 BM25 matches. Reasoning coverage measures which appear in the predicted chain. Line overlap requires both the file and the line range to match. Causal support measures how many consecutive predicted steps follow a directed edge in the map. Guard checks measure whether the predicted chain reaches the source lines for known guards or missing guards. None of these scores establishes that the predicted effect occurred.

The web demo bundles saved runs for the duplicate webhook, database timeout and Redis outage faults. The comparison scores below cover the same three scenarios.

The combined historical baseline is in [benchmarks](benchmarks.md) and `bench/results-combined.json`. It is re-scored with the current expectations, and all three runs are saved artifacts, not fresh model calls.

All three comparison scenarios have since been rerun live on the pinned map; their combined values are in [benchmarks](benchmarks.md).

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

Steps may be branching: a step can list explicit `predecessors`, a `branch` name and a `terminal` flag, and the model can propose missing relationships in `proposedEdges` with a source ref. Proposed edges are validated like other citations but stay unconfirmed; they are never counted as source support. Each step's evidence state is `predicted`, `source_supported` (an independently resolved forward import plus verified lines) or `experimentally_verified` (only after an isolated test reproduces the declared assertion). The first step and a bare map edge never earn source support.

The disposable Docker sandbox used to check generated tests is described in `sandbox/README.md`, with results in `sandbox/results.json`.

### Check duplicate callback behavior

With the trusted pinned Dub checkout in `fixtures/repos/dub`, run `node scripts/check-dub-callback.mjs` on Node.js 24. It invokes the real callback and failure counter with in-memory dependencies. It checks four sequential pairs of status codes for one event ID. Two successful callbacks record two events with no failures. Two failed callbacks increment the counter twice. A success after a failure resets the counter. This test does not simulate queue delivery, database concurrency or automatic disablement.

## Recheck saved traces without API calls

Save the output of each benchmark simulation under a separate scenario folder. For example, run from the repository root with a pinned Dub map in `.chaosmap/dub`.

```bash
mkdir -p .chaosmap/run/db-timeout
npm run simulate -- fixtures/repos/dub --scenario db-timeout --graph .chaosmap/dub/chaosmap.json --out .chaosmap/run/db-timeout > .chaosmap/run/db-timeout/run.log 2>&1
```

Repeat for each scenario in `bench/expected.json`. The simulation commands use Savant. The following two commands work offline with those saved responses and logs.

```bash
npx tsx scripts/recheck-traces.mts fixtures/repos/dub .chaosmap/dub/chaosmap.json .chaosmap/run .chaosmap/rechecked
npx tsx scripts/combine-bench.mts .chaosmap/rechecked
```

Choose a new output directory for each recheck. The validator accepts the first valid response in request order, records rejected attempts and counts reported usage across all attempts. The comparison uses only that directory. It never fills missing scenarios with older runs.
