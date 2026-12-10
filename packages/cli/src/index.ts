#!/usr/bin/env node
import "dotenv/config";
import { resolve } from "node:path";
import { Command } from "commander";
import { packRepository } from "@chaosmap/core";

const program = new Command();

program
  .name("chaosmap")
  .description("Compile a codebase into an architecture circuit board")
  .version("0.0.0");

program
  .command("map")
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

    console.log(`repo        ${result.repo}`);
    console.log(`commit      ${result.commitSha}`);
    console.log(`files       ${result.files.length}`);
    console.log(`lines       ${result.totalLines.toLocaleString()}`);
    console.log(`est tokens  ${result.estTokens.toLocaleString()}`);
    console.log(`truncated   ${result.truncated}`);
    console.log(`cached      ${result.cached}`);
    console.log(`snapshot    ${result.snapshotPath}`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
