#!/usr/bin/env node
import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { Command } from "commander";
import {
  BenchExpectedFileSchema,
  ChaosMapSchema,
  mapRepository,
  draftRegressionTest,
  type Ref,
  packRepository,
  readJsonFile,
  runBench,
  scenarioForSimulation,
  savantConfigFromEnv,
  SavantClient,
  simulateRepository,
  SimulationResultSchema,
  verifyInIsolation,
  type PackResult,
  type SimulationTrigger,
} from "@chaosmap/core";

const program = new Command();

function printPackSummary(result: PackResult): void {
  console.log(`repo        ${result.repo}`);
  console.log(`commit      ${result.commitSha}`);
  console.log(`files       ${result.files.length}`);
  console.log(`lines       ${result.totalLines.toLocaleString()}`);
  console.log(`est tokens  ${result.estTokens.toLocaleString()}`);
  console.log(`truncated   ${result.truncated}`);
  console.log(`cached      ${result.cached}`);
  console.log(`snapshot    ${result.snapshotPath}`);
}

program
  .name("chaosmap")
  .description("Compile a codebase into an architecture circuit board")
  .version("0.0.0");

program
  .command("pack")
  .description("Pack a repository into a line-numbered snapshot for Savant")
  .argument("<repoPath>", "path to the repository")
  .option("--max-tokens <n>", "token budget for the snapshot", (value) => Number.parseInt(value, 10))
  .option("--out <dir>", "artifact directory")
  .option("--force", "ignore the snapshot cache", false)
  .action(async (repoPath: string, options: { maxTokens?: number; out?: string; force: boolean }) => {
    const result = await packRepository({
      root: resolve(repoPath),
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
      ...(options.out === undefined ? {} : { outDir: options.out }),
      force: options.force,
    });
    printPackSummary(result);
  });

program
  .command("map")
  .description("Pack a repository and compile its architecture graph with Savant")
  .argument("<repoPath>", "path to the repository")
  .option("--max-tokens <n>", "token budget for the snapshot", (value) => Number.parseInt(value, 10))
  .option("--max-nodes <n>", "maximum graph nodes", (value) => Number.parseInt(value, 10))
  .option("--max-repairs <n>", "maximum Savant repair attempts", (value) => Number.parseInt(value, 10))
  .option("--out <dir>", "artifact directory")
  .option("--force", "ignore the snapshot cache", false)
  .action(
    async (
      repoPath: string,
      options: { maxTokens?: number; maxNodes?: number; maxRepairs?: number; out?: string; force: boolean },
    ) => {
      const client = new SavantClient({
        ...savantConfigFromEnv(),
        timeoutMs: 30 * 60_000,
        maxRetries: 3,
      });
      const result = await mapRepository({
        root: resolve(repoPath),
        client,
        ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
        ...(options.maxNodes === undefined ? {} : { maxNodes: options.maxNodes }),
        ...(options.maxRepairs === undefined ? {} : { maxRepairAttempts: options.maxRepairs }),
        ...(options.out === undefined ? {} : { outDir: options.out }),
        force: options.force,
        log: (message) => console.log(message),
      });
      console.log(`attempts    ${result.attempts}`);
      console.log(`nodes       ${result.chaosmap.nodes.length}`);
      console.log(`edges       ${result.chaosmap.edges.length}`);
      console.log(`usage       ${result.usage.promptTokens} in / ${result.usage.completionTokens} out`);
      console.log(`graph       ${result.chaosmapPath}`);
    },
  );

program
  .command("simulate")
  .description("Trace the blast radius of a chaos fault or PR diff")
  .argument("<repoPath>", "path to the repository")
  .option("--fault <text>", "chaos fault, for example \"redis-down\"")
  .option("--start-node <id>", "first affected graph node for a custom fault")
  .option("--scenario <id>", "run a predefined benchmark scenario")
  .option("--expected <file>", "scenario definitions", "bench/expected.json")
  .option("--diff <file>", "path to a git diff or patch file")
  .option("--graph <file>", "path to chaosmap.json")
  .option("--max-repairs <n>", "maximum Savant repair attempts", (value) => Number.parseInt(value, 10))
  .option("--out <dir>", "artifact directory")
  .action(
    async (
      repoPath: string,
      options: { scenario?: string; expected: string; startNode?: string; fault?: string; diff?: string; graph?: string; maxRepairs?: number; out?: string },
    ) => {
      const root = resolve(repoPath);
      const outDir = options.out ?? join(root, ".chaosmap");
      const graphPath = options.graph ?? join(outDir, "chaosmap.json");
      const chaosmap = ChaosMapSchema.parse(await readJsonFile(graphPath));

      if ([options.fault, options.diff, options.scenario].filter(v => v !== undefined).length !== 1 ||
          (options.startNode !== undefined && !options.fault)) {
        throw new Error("Choose --scenario, --fault [--start-node] or --diff.");
      }
      let trigger: SimulationTrigger;
      if (options.scenario !== undefined) {
        const suite = BenchExpectedFileSchema.parse(await readJsonFile(resolve(options.expected)));
        const scenario = suite.scenarios.find(s => s.id === options.scenario);
        if (!scenario || suite.commitSha !== chaosmap.repo.commitSha || suite.repo !== chaosmap.repo.name) {
          throw new Error("Unknown scenario or mismatched repository revision.");
        }
        trigger = { kind: "fault", input: scenario.trigger, ...(scenario.startNode && { startNode: scenario.startNode }) };
      } else if (options.fault?.trim()) {
        trigger = { kind: "fault", input: options.fault, ...(options.startNode && { startNode: options.startNode }) };
      } else if (options.diff) {
        trigger = { kind: "diff", input: await readFile(resolve(options.diff), "utf8") };
      } else {
        throw new Error("Provide a nonempty fault or diff.");
      }

      const client = new SavantClient({
        ...savantConfigFromEnv(),
        timeoutMs: 30 * 60_000,
        maxRetries: 3,
      });
      const result = await simulateRepository({
        root,
        client,
        chaosmap,
        trigger,
        outDir,
        ...(options.maxRepairs === undefined ? {} : { maxRepairAttempts: options.maxRepairs }),
        log: (message) => console.log(message),
      });

      for (const hop of result.simulation.hops) {
        console.log(`hop ${hop.hop}  ${hop.severity.padEnd(17)} ${hop.nodeId}`);
        console.log(`        ${hop.ref.file}:${hop.ref.startLine}-${hop.ref.endLine}`);
        console.log(`        ${hop.mechanism}`);
      }
      console.log(
        `test        ${result.simulation.regressionTest?.filename ?? "none"}`,
      );
      console.log(`attempts    ${result.attempts}`);
      console.log(`usage       ${result.usage.promptTokens} in / ${result.usage.completionTokens} out`);
      console.log(`simulation  ${result.simulationPath}`);
    },
  );

program
  .command("bench")
  .description("Compare BM25 retrieval against saved model reasoning using source-backed expectations")
  .argument("<repoPath>", "path to the repository")
  .option("--expected <file>", "path to curated expected outcomes", "bench/expected.json")
  .option("--simulation <file>", "path to a saved simulation.json")
  .option("--graph <file>", "path to chaosmap.json")
  .option("--top-k <n>", "RAG chunks to retrieve", (value) => Number.parseInt(value, 10))
  .option("--out <dir>", "artifact directory")
  .action(
    async (
      repoPath: string,
      options: {
        expected: string;
        simulation?: string;
        graph?: string;
        topK?: number;
        out?: string;
      },
    ) => {
      const root = resolve(repoPath);
      const outDir = options.out ?? join(root, ".chaosmap");
      const graphPath = options.graph ?? join(outDir, "chaosmap.json");
      const chaosmap = ChaosMapSchema.parse(await readJsonFile(graphPath));
      const expected = BenchExpectedFileSchema.parse(await readJsonFile(resolve(options.expected)));
      const snapshot = await readFile(
        join(outDir, "packed", `${chaosmap.repo.commitSha}.txt`),
        "utf8",
      );

      let modelRefsByScenario: Record<string, Ref[]> | undefined;
      let modelHopsByScenario: Parameters<typeof runBench>[0]["modelHopsByScenario"] | undefined;
      let testStatusByScenario: Record<string, "verified" | "unverified" | "pending"> | undefined;
      try {
        const simulationPath = options.simulation ?? join(outDir, "simulation.json");
        const simulation = SimulationResultSchema.parse(await readJsonFile(simulationPath));
        const scenario = scenarioForSimulation(expected, simulation);
        modelRefsByScenario = { [scenario.id]: simulation.hops.map(hop => hop.ref) };
        modelHopsByScenario = { [scenario.id]: simulation.hops };
        try {
          const verification = (await readJsonFile(join(dirname(simulationPath), "verify.json"))) as {
            status?: string;
          };
          testStatusByScenario = {
            [scenario.id]: verification.status === "TEST_VERIFIED" ? "verified" : "unverified",
          };
        } catch {
          testStatusByScenario = { [scenario.id]: "pending" };
        }
      } catch (error) {
        if (options.simulation || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        console.log("no saved simulation: reasoning accuracy is pending");
      }

      const result = runBench({
        chaosmap,
        snapshot,
        expected,
        ...(modelRefsByScenario === undefined ? {} : { modelRefsByScenario }),
        ...(modelHopsByScenario === undefined ? {} : { modelHopsByScenario }),
        ...(testStatusByScenario === undefined ? {} : { testStatusByScenario }),
        ...(options.topK === undefined ? {} : { topK: options.topK }),
      });
      const benchmarkPath = join(outDir, "benchmark.json");
      await writeFile(benchmarkPath, JSON.stringify(result, null, 2));

      const percent = (value: number) => `${(value * 100).toFixed(0)}%`;
      for (const scenario of result.scenarios) {
        console.log(`scenario    ${scenario.id}`);
        console.log(`retrieval   ${percent(scenario.retrievalRecall)} of expected files`);
        console.log(
          `model cites ${scenario.reasoningRecall === null ? "pending" : `${percent(scenario.reasoningRecall)} of expected files`}`,
        );
        const lines = scenario.expected.filter(row => row.ragLineOverlap).length;
        const modelLines = scenario.expected.filter(row => row.modelLineOverlap).length;
        console.log(`line hits   search ${lines}/${scenario.expected.length}, model ${scenario.modelStatus === "pending" ? "pending" : modelLines + "/" + scenario.expected.length}`);
        console.log(
          `causal      ${scenario.causalSupport === null ? "pending" : percent(scenario.causalSupport)} of transitions supported by a graph edge`,
        );
        if (scenario.guards.length > 0) {
          console.log(
            `guards      ${scenario.guardReach === null ? "pending" : `${scenario.guards.filter(row => row.modelLineOverlap).length}/${scenario.guards.length}`}`,
          );
        }
        console.log(`test        ${scenario.testVerification}`);
        for (const row of scenario.expected) {
          const rag = row.ragRetrieved ? "rag:hit " : "rag:miss";
          const model =
            row.modelCited === null ? "model:pending" : row.modelCited ? "model:hit" : "model:miss";
          console.log(`  ${rag} ${model} ${row.file}:${row.startLine}`);
        }
      }
      const measured = result.scenarios.filter(row => row.modelStatus === "measured");
      if (measured.length && result.summary.avgReasoningRecall !== null) {
        const search = measured.reduce((sum, row) => sum + row.retrievalRecall, 0) / measured.length;
        console.log(
          `file coverage on ${measured.length}/${result.scenarios.length} scenarios: search ${percent(search)}, model ${percent(result.summary.avgReasoningRecall)}`,
        );
      } else {
        console.log(`search coverage ${percent(result.summary.avgRetrievalRecall)} | model pending`);
      }
      console.log(`benchmark   ${benchmarkPath}`);
    },
  );

program
  .command("generate-test")
  .description("Draft a Vitest test from a saved trace without executing it")
  .argument("<repoPath>")
  .requiredOption("--simulation <file>", "saved simulation.json")
  .action(async (repoPath: string, options: { simulation: string }) => {
    const root = resolve(repoPath);
    const simulation = SimulationResultSchema.parse(await readJsonFile(options.simulation));
    const outDir = dirname(resolve(options.simulation));
    const pack = await packRepository({ root, outDir });
    const result = await draftRegressionTest(root, pack, simulation, new SavantClient(savantConfigFromEnv()));
    const path = join(outDir, "simulation.with-test.json");
    await writeFile(path, JSON.stringify(result.simulation, null, 2), { flag: "wx" });
    console.log("draft", path, result.usage);
  });

program
  .command("verify")
  .description("Execute the regression test from a simulation and classify the result")
  .argument("<repoPath>", "path to the repository")
  .option("--simulation <file>", "path to simulation.json")
  .option("--max-repairs <n>", "maximum Savant repair attempts", (value) => Number.parseInt(value, 10))
  .option("--timeout <ms>", "test process timeout in milliseconds", (value) => Number.parseInt(value, 10))
  .option("--reviewed-fixture", "run an explicitly reviewed fixture test", false)
  .action(
    async (
      repoPath: string,
      options: { simulation?: string; maxRepairs?: number; timeout?: number; reviewedFixture?: boolean },
    ) => {
      const root = resolve(repoPath);
      const simulationPath = options.simulation ?? join(root, ".chaosmap", "simulation.json");
      const simulation = SimulationResultSchema.parse(await readJsonFile(simulationPath));
      const client = new SavantClient({
        ...savantConfigFromEnv(),
        timeoutMs: 10 * 60_000,
        maxRetries: 1,
      });
      const result = await verifyInIsolation({
        root,
        trust: options.reviewedFixture ? "reviewed" : "generated",
        simulation,
        client,
        ...(options.maxRepairs === undefined ? {} : { maxRepairs: options.maxRepairs }),
        ...(options.timeout === undefined ? {} : { timeoutMs: options.timeout }),
        log: (message) => console.log(message),
      });
      console.log(`status      ${result.status}`);
      console.log(`reason      ${result.reason}`);
      console.log(`controls    load:${result.controls.load} intendedFailure:${result.controls.intendedFailure}`);
      console.log(`isolation   ${result.workdirRemoved ? "removed" : "kept"}`);
      console.log(`attempts    ${result.attempts}`);
      console.log(`test        ${result.filename}`);
      await writeFile(
        join(dirname(simulationPath), "verify.json"),
        JSON.stringify(
          {
            status: result.status,
            reason: result.reason,
            controls: result.controls,
            filename: result.filename,
          },
          null,
          2,
        ),
      );
      console.log("output");
      console.log(result.output.slice(0, 4000));
    },
  );

program
  .command("doctor")
  .description("Check Savant API connectivity with a tiny request")
  .action(async () => {
    const client = new SavantClient({ ...savantConfigFromEnv(), timeoutMs: 60_000, maxRetries: 0 });
    const response = await client.complete(
      [{ role: "user", content: "Reply with exactly: CHAOSMAP_OK" }],
      { maxTokens: 512 },
    );
    console.log(`model    ${response.model}`);
    console.log(`content  ${response.content.trim()}`);
    console.log(`usage    ${response.usage.promptTokens} in / ${response.usage.completionTokens} out`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
