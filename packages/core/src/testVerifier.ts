import { spawn } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { packRepository } from "./packer";
import { stripCodeFences, type SavantClient } from "./savant";
import type { SimulationResult } from "./schemas";

export interface TestRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type TestRunner = (filename: string) => Promise<TestRun>;

export interface RepairInput {
  code: string;
  output: string;
  filename: string;
}

export interface VerifyTestOptions {
  root: string;
  simulation: SimulationResult;
  client?: SavantClient;
  maxRepairs?: number;
  timeoutMs?: number;
  runner?: TestRunner;
  repair?: (input: RepairInput) => Promise<string>;
  log?: (message: string) => void;
}

export interface VerifyTestResult {
  status: "TEST_VERIFIED" | "UNEXPECTED_PASS" | "UNVERIFIED";
  reason: string;
  attempts: number;
  filename: string;
  finalCode: string;
  output: string;
}

const SETUP_ERROR =
  /Failed to resolve import|Cannot find module|SyntaxError|Transform failed|No test suite found|failed to load|Could not resolve|Startup Error/i;

function isSetupError(output: string): boolean {
  return SETUP_ERROR.test(output);
}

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

function runVitest(
  binary: string,
  cwd: string,
  relativeTest: string,
  timeoutMs: number,
): Promise<TestRun> {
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

async function repairWithSavant(
  client: SavantClient,
  root: string,
  input: RepairInput,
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
      content: `The test file ${input.filename} failed to load or run.\n\nTEST FILE\n${input.code}\n\nERROR OUTPUT\n${input.output.slice(0, 6000)}\n\nRELEVANT SOURCE\n${pack.text}`,
    },
  ]);
  return stripCodeFences(response.content);
}

async function createVitestRunner(root: string, timeoutMs: number): Promise<TestRunner> {
  const vitest = await resolveVitest(root);
  return (file) => runVitest(vitest, root, file, timeoutMs);
}

export async function verifyRegressionTest(options: VerifyTestOptions): Promise<VerifyTestResult> {
  const regressionTest = options.simulation.regressionTest;
  if (!regressionTest) throw new Error("simulation has no regressionTest");

  const maxRepairs = options.maxRepairs ?? 2;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const log = options.log ?? (() => {});
  const expectedFailure = regressionTest.expectedFailure;
  const filename = basename(regressionTest.filename).endsWith(".chaosmap.test.ts")
    ? basename(regressionTest.filename)
    : `${basename(regressionTest.filename).replace(/\.[^.]+$/, "")}.chaosmap.test.ts`;
  const path = join(options.root, filename);
  const runner: TestRunner = options.runner ?? (await createVitestRunner(options.root, timeoutMs));
  const client = options.client;
  const repair =
    options.repair ??
    (client ? (input: RepairInput) => repairWithSavant(client, options.root, input) : undefined);

  let code = regressionTest.code;
  let output = "";

  for (let attempt = 1; attempt <= maxRepairs + 1; attempt += 1) {
    log(`running regression test attempt ${attempt}/${maxRepairs + 1}`);
    await writeFile(path, code);
    let run: TestRun;
    try {
      run = await runner(filename);
    } catch (error) {
      return {
        status: "UNVERIFIED",
        reason: `test runner failed: ${error instanceof Error ? error.message : String(error)}`,
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    } finally {
      await rm(path, { force: true });
    }
    output = [run.stdout, run.stderr].filter(Boolean).join("\n");

    if (run.timedOut) {
      return {
        status: "UNVERIFIED",
        reason: `test process timed out after ${timeoutMs}ms`,
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    }
    if (run.exitCode === null) {
      return {
        status: "UNVERIFIED",
        reason: "test process did not report an exit code",
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    }
    if (run.exitCode === 0) {
      return {
        status: "UNEXPECTED_PASS",
        reason: "test passed, so the failure was not reproduced",
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    }
    if (isSetupError(output)) {
      if (attempt > maxRepairs) break;
      if (!repair) break;
      log("test failed to load, asking for a repair");
      code = await repair({ code, output, filename });
      continue;
    }
    if (!expectedFailure) {
      return {
        status: "UNVERIFIED",
        reason: "no expected failure was declared, so the failure cannot be attributed",
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    }
    if (!output.toLowerCase().includes(expectedFailure.toLowerCase())) {
      return {
        status: "UNVERIFIED",
        reason: `failure did not match the expected assertion "${expectedFailure}"`,
        attempts: attempt,
        filename,
        finalCode: code,
        output,
      };
    }
    return {
      status: "TEST_VERIFIED",
      reason: `reproduced the expected failure: ${expectedFailure}`,
      attempts: attempt,
      filename,
      finalCode: code,
      output,
    };
  }

  return {
    status: "UNVERIFIED",
    reason: isSetupError(output)
      ? "test kept failing to load after repairs"
      : "no verified failure was reproduced",
    attempts: maxRepairs + 1,
    filename,
    finalCode: code,
    output,
  };
}
