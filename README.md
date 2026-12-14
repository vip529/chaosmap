# ChaosMap

Trace how a failure could spread through a codebase. Follow each step back to the source and inspect a proposed regression test.

## Try the demo

Use Node.js 24 and npm. The saved replay needs no API key.

```bash
git clone https://github.com/vip529/chaosmap.git
cd chaosmap
npm ci
npm run web
```

Open the local URL printed in the terminal. Select **Trace impact** to follow a duplicate webhook through Dub. Select a step to see the code behind it.

![Seven predicted effects of a duplicate webhook in Dub](docs/preview.png)

## How it uses SubQ Savant

Savant reads the packed repository with line numbers to map dependencies. ChaosMap checks the file and line references against the checkout. Savant then reads the code, map and proposed fault together to predict the chain of effects and draft a regression test.

The [saved run](replay/dub/manifest.json) used 2,235,548 input tokens for the simulation. The seven steps are predictions. All three comparison scenarios were rerun on the pinned map; combined metrics are documented in [docs/benchmarks.md](docs/benchmarks.md). The bundled replay covers the duplicate webhook.

Measured retrieval, reasoning, causal support, guard checks and their limitations are documented in [docs/benchmarks.md](docs/benchmarks.md). Model output is never used as ground truth.

[Analyze your own repository, verify tests and compare results](docs/usage.md)

## Credits

ChaosMap is [MIT licensed](LICENSE). Dub source excerpts retain their [AGPL-3.0 terms](replay/dub/NOTICE.md). Bricolage Grotesque and Public Sans use the [SIL Open Font License](apps/web/public/fonts/).
