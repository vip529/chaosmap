# X post draft

Draft only. Do not post without review. Replace the placeholders.

---

ChaosMap: point SubQ Savant at an entire TypeScript repo in one 2.2M-token request.

It compiles the architecture graph, checks every file:line citation against the source, then simulates a fault or PR diff hop by hop and writes a regression test.

Saved dub run, replayed offline with no key:
- 2,270 files and 2.2M input tokens in one map request
- 115 nodes and 245 edges
- 7-hop duplicate-webhook cascade
- BM25 retrieval and model reasoning scored separately against source-backed expectations

Repo: <repo link>
@subquadratic #BuiltWithSavant #contest
