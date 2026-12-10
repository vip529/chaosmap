# ChaosMap

ChaosMap compiles an entire codebase into an interactive architecture circuit board and a pre-merge blast-radius simulator. Point it at a repository, merge a scary PR or kill a dependency, and Savant traces the multi-hop failure cascade across the full stack with exact `file:line` evidence, then generates and executes a regression test that reproduces the failure.

Built for The Contextmaxxing Competition. The core work is done by **SubQ Savant** (`subq-savant-1.4`) through the SubQ API at `https://api.subq.ai/v1`, inside a single request over the whole repository. No chunking, no retrieval.

## How ChaosMap uses Savant

Every core stage sends the complete packed repository in one request, which is only possible because Savant has a 4M-token context window:

1. **Architecture mapping.** The full line-numbered repository (2.2M tokens for `dub`) plus an output contract goes to Savant in one call. It returns the runtime graph: API routes, middleware, auth guards, workers, queues, tables, caches, webhooks and external services, with directed edges and a `file:line` ref for every node and edge.

2. **Grounding verification.** A deterministic verifier checks every citation against the local repo: the file must exist, the range must be in bounds, and the cited symbol must appear inside the range. Invalid entries are sent back to Savant with the exact problems, up to two repairs. Nothing unverified is ever rendered.

3. **Blast-radius simulation.** The cached full repo, the architecture graph, and a chaos fault (`duplicate-webhook`, `redis-down`, ...) or a PR diff go to Savant together. It traces the cascade hop by hop and classifies each hit as `HARD_CRASH`, `SILENT_CORRUPTION` or `GRACEFUL_DEGRADE`, explicitly checking for missing try/catch, missing timeouts, missing idempotency keys and cross-file schema mismatches. It also writes a Vitest regression test for the highest-severity unguarded failure.

4. **Test verification.** The generated test runs in a child process with a 15 second timeout, then the file is cleaned up. Load or syntax errors are fed back to Savant for repair. A test that reproduces the real failure is tagged `TEST_VERIFIED`.

5. **RAG comparison.** A local BM25 index (`minisearch`) over chunked files answers the same fault query. On `dub`, BM25 retrieved 1 of 7 cascade hops while Savant covered 7 of 7.

## Results on `dub` (public OSS repo, commit `d491d09`)

| Stage | Result |
| --- | --- |
| Packed input | 2270 files, 214,745 lines, ~1.87M estimated tokens |
| Map request | 2,205,048 actual input tokens in one request |
| Graph | 115 nodes, 245 edges, all citations verified |
| Cascade (`duplicate-webhook`) | 7 hops, all citations verified |
| Example hop 1 | `apps/web/lib/webhook/qstash.ts:92-94`, which contains `// TODO: Add deduplicationId to the webhook` |
| BM25 RAG | 1/7 hops, 0% downstream recall |
| Savant 4M | 7/7 hops, 100% downstream recall |

## Repository layout

```
packages/core   schemas, packer, Savant client, mapper, citation verifier,
                simulator, test verifier, BM25 benchmark
packages/cli    chaosmap pack | map | simulate | verify | bench | doctor
apps/web        React Flow circuit board, cascade playback, evidence drawer,
                RAG comparison tab
fixtures/demo-app  small reproducible app for executable test verification
```

## Quickstart

```bash
npm install
echo "SUBQ_API_KEY=your_key" > .env

# pack and map a repo (one 4M-context Savant call)
npx tsx packages/cli/src/index.ts map path/to/repo --out .chaosmap/repo

# trace a fault through the graph
npx tsx packages/cli/src/index.ts simulate path/to/repo --fault duplicate-webhook --out .chaosmap/repo

# run the generated regression test
npx tsx packages/cli/src/index.ts verify path/to/repo --simulation .chaosmap/repo/simulation.json

# BM25 vs 4M comparison
npx tsx packages/cli/src/index.ts bench path/to/repo --out .chaosmap/repo

# circuit board
npm run web
```

Artifacts (`chaosmap.json`, `simulation.json`, `benchmark.json`, packed snapshots) are cached under `.chaosmap/` and keyed by commit SHA.

## Engineering rules

- Strict TypeScript: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, no `any`.
- Every Savant output is validated with Zod, with an automated repair call on parse failure.
- Citations are verified against the local repo before anything is rendered.
- Generated tests run sandboxed with a hard timeout and are always cleaned up.
- The SubQ key lives in `.env`, which is gitignored.

## License

MIT
