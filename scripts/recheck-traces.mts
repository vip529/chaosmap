// Offline only. Re-evaluate raw responses in request order with the current validator.
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  BenchExpectedFileSchema, ChaosMapSchema, packRepository, validateTrace,
} from "../packages/core/src/index.ts";

const [checkout, mapFile, runs, output] = process.argv.slice(2);
if (!checkout || !mapFile || !runs || !output || resolve(runs) === resolve(output)) {
  throw new Error("Usage: recheck-traces.mts <checkout> <map.json> <runs-dir> <new-output-dir>");
}
const root = resolve(checkout);
const chaosmap = ChaosMapSchema.parse(JSON.parse(await readFile(mapFile, "utf8")));
const suite = BenchExpectedFileSchema.parse(JSON.parse(await readFile("bench/expected.json", "utf8")));
if (suite.commitSha !== chaosmap.repo.commitSha || suite.repo !== chaosmap.repo.name) {
  throw new Error("Benchmark and map refer to different checkouts");
}
await mkdir(output);
for (const scenario of suite.scenarios) {
  const source = join(runs, scenario.id);
  const names = (await readdir(source)).filter(name => /^simulate\.attempt-\d+\.raw\.txt$/.test(name))
    .sort((a,b) => a.localeCompare(b, "en", { numeric: true }));
  const outDir = join(output, scenario.id);
  const pack = await packRepository({ root, outDir });
  if (pack.commitSha !== suite.commitSha) throw new Error("Checkout does not match benchmark");
  const trigger = { kind: "fault" as const, input: scenario.trigger,
    ...(scenario.startNode && { startNode: scenario.startNode }) };
  const log = await readFile(join(source, "run.log"), "utf8");
  const loggedScenario = log.match(/--scenario\s+(\S+)/)?.[1];
  if (loggedScenario !== scenario.id) throw new Error(`Missing or mismatched scenario in ${source}/run.log`);
  const calls = [...log.matchAll(/attempt (\d+) usage: (\d+) in \/ (\d+) out/g)];
  const promptTokens = calls.reduce((sum, m) => sum + Number(m[2]), 0);
  const completionTokens = calls.reduce((sum, m) => sum + Number(m[3]), 0);
  const rejected = [];
  let accepted: string | null = null;
  for (const name of names) {
    const raw = await readFile(join(source, name), "utf8");
    const { simulation, issues } = await validateTrace({ root, chaosmap, trigger }, raw);
    if (!simulation) {
      rejected.push({ name, issues });
      continue;
    }
    accepted = name;
    await writeFile(join(outDir, "simulation.json"), JSON.stringify(simulation, null, 2));
    await writeFile(join(outDir, "chaosmap.json"), JSON.stringify(chaosmap));
    break;
  }
  await writeFile(join(outDir, "simulate.summary.json"), JSON.stringify({
    offlineRevalidation: true, source, accepted, rejected, attempts: names.length,
    ...(names.length && calls.length === names.length && {
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens },
    }),
  }, null, 2));
  console.log(scenario.id, accepted ?? rejected);
  if (!accepted) process.exitCode = 1;
}
