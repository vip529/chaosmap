# Replay notice and attribution

`replay/dub/` contains a sanitized, offline replay of a saved ChaosMap run against
[dub](https://github.com/dubinc/dub) at commit `d491d094ff6d0285916338ce9df27a21690df4e8`.

- Most of Dub is licensed under AGPL-3.0. A copy of Dub's license is in `DUB-LICENSE.md`.
- Directories marked `(ee)` are under the Dub.co Commercial License, not AGPL.
  **No source from `(ee)` directories is reproduced here.** The graph only cites
  their file paths, line numbers and HTTP method names as factual references.
- The short source excerpts in `evidence.json` are included only to show the cited
  evidence for the failure cascade. They remain the property of the Dub authors and
  are not relicensed by ChaosMap's MIT license.
- No API keys, environment values, or absolute local paths are included.
- This replay contains saved model output. It is not a live run and it is not ground
  truth.
