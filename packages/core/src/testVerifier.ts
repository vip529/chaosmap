import { spawn } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { packRepository } from "./packer";
import { stripCodeFences, type SavantClient } from "./savant";
import type { SimulationResult } from "./schemas";

export interface VerifyTestOptions {
  root: string;
  simulation: SimulationResult;
  client?: SavantClient;
  maxRepairs?: number;
  timeoutMs?: number;
  log?: (message: string) => void;
}

export interface VerifyTestResult {
  status: "TEST_VERIFIED" | "UNEXPECTED_PASS" | "UNVERIFIED";
  attempts: number;
  filename: string;
  finalCode: string;
  output: string;
}

interface TestRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const SETUP_ERROR =
  /Failed to resolve import|Cannot find module|SyntaxError|Transform failed|No test suite found|failed to load|Could not resolve/i;

async function resolveVitest(start: string): Promise<string> {
  let dir = start;
  while (true) {
    const candidate = join(dir, "node_modules", ".bin", "vitest");
    try {
      await access(candidate);
      return candidate;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return "vitest";
      dir = parent;
    }
  }
}

function runVitest(binary: string, cwd: string, relativeTest: string, timeoutMs: number): Promise<TestRun> {
  return new Promise((resolve) => {
    const child = spawn(binary, ["run", relativeTest], {
      cwd,
      env: { ...process.env, CI: "1" },
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
  });
}

async function repairTest(
  client: SavantClient,
  root: string,
  code: string,
  output: string,
  filename: string,
): Promise<string> {
  const pack = await packRepository({
    root,
    maxTokens: 40_000,
    outDir: join(root, ".chaosmap"),
    force: true,
  });
  const response = await client.complete([
    {
      role: "system",
      content:
        "You fix broken Vitest regression tests. Return only the corrected test file, no prose and no markdown fences.",
    },
    {
      role: "user",
      content: `The test file ${filename} failed to load or run.\n\nTEST FILE\n${code}\n\nERROR OUTPUT\n${output.slice(0, 6000)}\n\nRELEVANT SOURCE\n${pack.text}`,
    },
  ]);
  return stripCodeFences(response.content);
}

export async function verifyRegressionTest(options: VerifyTestOptions): Promise<VerifyTestResult> {
  const regressionTest = options.simulation.regressionTest;
  if (!regressionTest) throw new Error("simulation has no regressionTest");

  const maxRepairs = options.maxRepairs ?? 2;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const log = options.log ?? (() => {});
  const filename = basename(regressionTest.filename).endsWith(".chaosmap.test.ts")
    ? basename(regressionTest.filename)
    : `${basename(regressionTest.filename).replace(/\.[^.]+$/, "")}.chaosmap.test.ts`;
  const path = join(options.root, filename);
  const vitest = await resolveVitest(options.root);

  let code = regressionTest.code;
  let output = "";

  for (let attempt = 1; attempt <= maxRepairs + 1; attempt += 1) {
    log(`running regression test attempt ${attempt}/${maxRepairs + 1}`);
    await writeFile(path, code);
    const run = await runVitest(vitest, options.root, filename, timeoutMs);
    await rm(path, { force: true });
    output = [run.stdout, run.stderr].filter(Boolean).join("\n");

    if (run.timedOut) {
      return {
        status: "UNVERIFIED",
        attempts: attempt,
        filename,
        finalCode: code,
        output: `${output}\n[timed out after ${timeoutMs}ms]`,
      };
    }
    if (run.exitCode === 0) {
      return { status: "UNEXPECTED_PASS", attempts: attempt, filename, finalCode: code, output };
    }
    if (!SETUP_ERROR.test(output)) {
      return { status: "TEST_VERIFIED", attempts: attempt, filename, finalCode: code, output };
    }
    if (!options.client || attempt > maxRepairs) break;
    log("test failed to load, asking Savant to repair it");
    code = await repairTest(options.client, options.root, code, output, filename);
  }

  return { status: "UNVERIFIED", attempts: maxRepairs + 1, filename, finalCode: code, output };
}
