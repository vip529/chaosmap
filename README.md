# ChaosMap

ChaosMap compiles an entire codebase into an interactive architecture circuit board and a pre-merge blast-radius simulator. Point it at a repository, trigger a fault or paste a PR diff, and Savant traces the multi-hop failure cascade across the full stack with exact `file:line` evidence, then writes a regression test.

The core work is done by **SubQ Savant** (`subq-savant-1.4`) through the SubQ API at `https://api.subq.ai/v1`, in a single request over the whole repository. No chunking, no retrieval.

## How ChaosMap uses Savant

1. **Architecture mapping.** The full line-numbered repository plus an output contract goes to Savant in one call. It returns the runtime graph: API routes, middleware, auth guards, workers, queues, tables, caches, webhooks and external services, with a `file:line` ref for every node and edge.
2. **Grounding verification.** A deterministic verifier checks every citation against the local repo: the file must exist, the range must be in bounds, and the cited symbol must appear inside the range. Invalid entries go back to Savant with the exact problems, up to two repairs. Nothing unverified is rendered.
3. **Blast-radius simulation.** The cached full repo, the graph and a fault or PR diff go to Savant together. It traces the cascade hop by hop, classifies each hit as `HARD_CRASH`, `SILENT_CORRUPTION` or `GRACEFUL_DEGRADE`, and writes a Vitest regression test for the highest-severity unguarded failure.
4. **Test verification.** The generated test runs in a temporary file inside the target repo with a 15 second timeout and is removed afterwards. `TEST_VERIFIED` is only returned when the failure output contains the declared expected assertion. Setup errors can be repaired by Savant. Everything else fails closed.

## Repository layout

```
packages/core    schemas, packer, Savant client, mapper, citation verifier,
                 simulator, test verifier, benchmark
packages/cli     chaosmap pack | map | simulate | verify | bench | doctor
apps/web         React Flow circuit board, cascade playback, evidence drawer,
                 retrieval vs reasoning tab
bench/           source-backed expected outcomes for the benchmark
replay/dub/      sanitized offline replay of the saved Dub run
fixtures/demo-app  small reviewed app for executable test verification
scripts/         replay generator and Playwright demo recorders
docs/            contest drafts and the phone demo
```

## Quickstart

```bash
npm install
cp .env.example .env        # add SUBQ_API_KEY for live model commands
npm run web                # circuit board; the bundled replay needs no key
```

CLI, from the repository root:

```bash
npx tsx packages/cli/src/index.ts map path/to/repo --out .chaosmap/repo
npx tsx packages/cli/src/index.ts simulate path/to/repo --fault duplicate-webhook --out .chaosmap/repo
npx tsx packages/cli/src/index.ts verify path/to/repo --simulation .chaosmap/repo/simulation.json
npx tsx packages/cli/src/index.ts bench path/to/repo --out .chaosmap/repo
npx tsx packages/cli/src/index.ts doctor
```

Artifacts are cached under `.chaosmap/` and keyed by commit SHA.

## Offline replay

`replay/dub/` is a sanitized, keyless replay of a saved ChaosMap run on
[dub](https://github.com/dubinc/dub) at `d491d09`. The web app labels it **offline replay**;
if local `.chaosmap/` artifacts are present they replace it and the label becomes **live artifacts**.
No mock data is shown.

- **Requests:** 3 total. Map: 2 attempts, 1 repair. Simulate: 1 attempt, 0 repairs.
- **Usage:** map 4,430,309 input and 88,965 output tokens across both attempts; simulate 2,235,548 input and 30,647 output tokens.
- **Contents:** sanitized graph, simulation, per-hop source excerpts, benchmark, and a manifest with counts and attribution.
- **Sanitization:** absolute repository root replaced with `.`, no API keys or environment values, excerpts capped at 16 lines per hop.
- **License:** dub is AGPL-3.0 except directories marked `(ee)`. The short excerpts remain Dub's work. See `replay/dub/NOTICE.md`.

The replay is saved model output. It is not a live run and not ground truth.

## Benchmark: retrieval and reasoning scored separately

`bench/expected.json` lists three scenarios with expected files chosen from source
inspection of the pinned commit, each with a line range and a reason. Model output is
never used to define the ground truth.

At top-12 BM25 chunks over the full packed repository:

| Scenario | BM25 retrieval coverage | Model reasoning coverage |
| --- | --- | --- |
| duplicate-webhook | 100% (3/3) | 100% (3/3), measured |
| redis-down | 75% (3/4) | pending, no saved cascade |
| db-timeout | 67% (2/3) | pending, no saved cascade |

Overall retrieval coverage is 81%. Model reasoning is measured on 1 of 3 scenarios.
The saved model cascade is compared against the same expectations, never treated as
the answer key. For `duplicate-webhook`, BM25 retrieved every expected file, so
retrieval alone is not the differentiator; producing the causal cascade is.

Caveats: the expectations are curated from source inspection and marked
`reviewed: false` until the owner reviews them. Reasoning results for `redis-down`
and `db-timeout` are unmeasured and labeled pending.

## Test verification

`chaosmap verify` runs the regression test from a simulation and classifies it:

- `TEST_VERIFIED`: the test failed, and the output contains the `expectedFailure` string declared with the test.
- `UNEXPECTED_PASS`: the test passed, so the failure was not reproduced.
- `UNVERIFIED`: no expected failure declared, a different error, a timeout, or a process error. This path fails closed.

The runner writes one `*.chaosmap.test.ts` file, runs it in a child process with a 15 second timeout, and always deletes it. This is isolation and cleanup, not a sandbox. Only run it on repositories you trust.

## Checks

```bash
npm test                     # 21 unit tests over packer, citations, benchmark, verifier, replay
npm run typecheck
npm run build -w @chaosmap/web
```

The repository's own tests use temporary hands-written fixtures and injected runners. They never execute model-generated code.

## Limitations

- Ground-truth expectations are not yet owner-reviewed.
- Model reasoning is measured for one saved scenario only; the other two are pending.
- The replay covers one fault. Other fault buttons are disabled in the UI.
- The web board has no live simulation trigger; it plays saved artifacts.
- Board layout is lane-based rather than dagre or ELK.
- The demo video is `.webm`; this machine has no ffmpeg for mp4 conversion.

## License

ChaosMap is MIT licensed. Short source excerpts in `replay/dub/` are from Dub's AGPL-3.0 code and remain under that license. No source from Dub directories marked `(ee)` is reproduced. See `replay/dub/NOTICE.md` and `replay/dub/DUB-LICENSE.md`.

### Typography

The interface bundles Latin variable fonts from Fontsource for offline use. [Bricolage Grotesque](https://github.com/ateliertriay/bricolage) and [Public Sans](https://github.com/uswds/public-sans) are distributed under the SIL Open Font License 1.1. See [font credits and licenses](apps/web/public/fonts/).
