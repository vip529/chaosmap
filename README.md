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

Open the local URL printed in the terminal. Without a key, pick a **Saved example** (duplicate webhook, database timeout or Redis outage) and select **Play** to follow it through Dub step by step. Select a step to see the code behind it.

To trace your own failures, set `SUBQ_API_KEY` in `.env` and restart. Choose **Repository → Add a repository…**, paste a GitHub URL or a local folder path, and Savant maps the whole codebase once. Then type any failure into **What fails?** and select **Trace**. Each step takes a few minutes and uses SubQ credits.

![Seven predicted effects of a duplicate webhook in Dub](docs/preview.png)

## How it uses SubQ Savant

Savant reads the packed repository with line numbers to map dependencies: about 4.4 million tokens of Dub in a single request. ChaosMap checks the file and line references against the checkout. Savant then reads the code, map and proposed fault together to predict how failures spread. An optional follow-up call drafts a regression test from the traced files.

ChaosMap draws parallel effects as branches. It flags transitions missing from the map and keeps predictions separate from verified tests.

The [bundled webhook replay](replay/dub/manifest.json) used 2,235,548 input tokens for the simulation. In a [separate three-scenario evaluation](docs/benchmarks.md), Savant covered 61% of expected source ranges and search covered 53%. Only 3 of 14 predicted transitions matched a forward map edge. One generated test reproduced a missed cache cleanup in [Docker with mocked services](sandbox/README.md).

[Analyze your own repository, verify tests and compare results](docs/usage.md)

## Credits

ChaosMap is [MIT licensed](LICENSE). Dub source excerpts retain their [AGPL-3.0 terms](replay/dub/NOTICE.md). Bricolage Grotesque and Public Sans use the [SIL Open Font License](apps/web/public/fonts/).
