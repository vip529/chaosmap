import { spawn } from "node:child_process";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
  testRoot?: string;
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

export interface IsolatedVerifyOptions extends Omit<VerifyTestOptions, "runner" | "testRoot"> {
  runner?: TestRunner;
  keepWorkdir?: boolean;
  trust?: "reviewed" | "generated";
}

export interface IsolatedVerifyResult extends VerifyTestResult {
  controls: { load: boolean; intendedFailure: boolean };
  workdirRemoved: boolean;
}

const SETUP_ERROR =
  /Failed to resolve import|Cannot find module|SyntaxError|Transform failed|No test suite found|failed to load|Could not resolve|Startup Error/i;

const CONTROL_FILE = "control.chaosmap.test.ts";

function controlTest(targetFile: string): string {
  const specifier = targetFile.startsWith(".") ? targetFile : `./${targetFile}`;
  return `import { expect, it } from "vitest";
import * as target from "${specifier}";

it("control: the cited module loads", () => {
  expect(target).toBeTypeOf("object");
});
`;
}

const NETWORK_GUARD = `import http from "node:http";
import https from "node:https";
import net from "node:net";

const deny = (what) => {
  throw new Error("network disabled during test verification: " + what);
};

globalThis.fetch = async () => deny("fetch");
net.Socket.prototype.connect = () => deny("net.connect");
http.request = () => deny("http.request");
http.get = () => deny("http.get");
https.request = () => deny("https.request");
https.get = () => deny("https.get");
`;

const ISOLATION_CONFIG = `import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["*.chaosmap.test.ts"],
    setupFiles: ["./network-guard.mjs"],
    environment: "node",
    pool: "forks",
  },
});
`;

function isSetupError(output: string): boolean {
  return SETUP_ERROR.test(output);
}

export function isolationEnv(
  workdir: string,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {
    CI: "1",
    NODE_ENV: "test",
    HOME: join(workdir, "home"),
    TMPDIR: join(workdir, "tmp"),
  };
  for (const key of ["PATH", "LANG", "LC_ALL", "TERM"]) {
    const value = base[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

export function networkGuardSource(): string {
  return NETWORK_GUARD;
}

const SECRET_FILE = /(^|\/)(\.env(\..*)?|.*\.pem|id_rsa|id_ed25519|credentials)$/;

async function createIsolationWorkdir(root: string): Promise<string> {
  const base = join(process.cwd(), ".chaosmap", "tmp");
  await mkdir(base, { recursive: true });
  const workdir = await mkdtemp(join(base, "verify-"));
  await mkdir(join(workdir, "home"), { recursive: true });
  await mkdir(join(workdir, "tmp"), { recursive: true });
  await cp(root, workdir, {
    recursive: true,
    filter: (src) =>
      !/(^|\/)(node_modules|\.git|\.chaosmap)(\/|$)/.test(src) && !SECRET_FILE.test(src),
  });
  await writeFile(join(workdir, "network-guard.mjs"), NETWORK_GUARD);
  await writeFile(join(workdir, "vitest.isolation.config.mjs"), ISOLATION_CONFIG);
  return workdir;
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
  options: { env?: NodeJS.ProcessEnv; config?: string } = {},
): Promise<TestRun> {
  return new Promise((resolve) => {
    const args = ["run", relativeTest, ...(options.config ? ["--config", options.config] : [])];
    const child = spawn(binary, args, {
      cwd,
      env: options.env ?? { ...process.env, CI: "1" },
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

function unverified(
  reason: string,
  attempts: number,
  filename: string,
  code: string,
  output: string,
): VerifyTestResult {
  return { status: "UNVERIFIED", reason, attempts, filename, finalCode: code, output };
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
  const testRoot = options.testRoot ?? options.root;
  const path = join(testRoot, filename);
  const runner: TestRunner = options.runner ?? (await createVitestRunner(testRoot, timeoutMs));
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
      return unverified(
        `test runner failed: ${error instanceof Error ? error.message : String(error)}`,
        attempt,
        filename,
        code,
        output,
      );
    } finally {
      await rm(path, { force: true });
    }
    output = [run.stdout, run.stderr].filter(Boolean).join("\n");

    if (run.timedOut) {
      return unverified(`test process timed out after ${timeoutMs}ms`, attempt, filename, code, output);
    }
    if (run.exitCode === null) {
      return unverified("test process did not report an exit code", attempt, filename, code, output);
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
      return unverified(
        "no expected failure was declared, so the failure cannot be attributed",
        attempt,
        filename,
        code,
        output,
      );
    }
    // Stack frames can echo the test source, including the expected message.
    // For drafts with a custom message require it on the actual error line.
    const diagnostics = code.includes(expectedFailure)
      ? output.replace(/\x1b\[[0-9;]*m/g, "").split("\n")
          .filter(line => /^\s*(AssertionError|Error):/.test(line)).join("\n")
      : output;
    if (!diagnostics.toLowerCase().includes(expectedFailure.toLowerCase())) {
      return unverified(
        `failure did not match the expected assertion "${expectedFailure}"`,
        attempt,
        filename,
        code,
        output,
      );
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

  return unverified(
    isSetupError(output)
      ? "test kept failing to load after repairs"
      : "no verified failure was reproduced",
    maxRepairs + 1,
    filename,
    code,
    output,
  );
}

export async function verifyInIsolation(
  options: IsolatedVerifyOptions,
): Promise<IsolatedVerifyResult> {
  const trust = options.trust ?? "generated";
  const timeoutMs = options.timeoutMs ?? 15_000;
  const log = options.log ?? (() => {});

  if (trust !== "reviewed") {
    return {
      ...unverified(
        "generated tests are not executed on the host: no OS sandbox with network disabled, an isolated filesystem and no credentials is available",
        1,
        CONTROL_FILE,
        "",
        "",
      ),
      controls: { load: false, intendedFailure: false },
      workdirRemoved: true,
    };
  }

  const workdir = await createIsolationWorkdir(options.root);
  const vitest = await resolveVitest(options.root);
  const runner: TestRunner =
    options.runner ??
    ((file) =>
      runVitest(vitest, workdir, file, timeoutMs, {
        env: isolationEnv(workdir),
        config: "vitest.isolation.config.mjs",
      }));

  try {
    const target = options.simulation.regressionTest?.targetRef.file ?? "src/index.ts";
    const control = controlTest(target);
    log("running the isolated load control");
    await writeFile(join(workdir, CONTROL_FILE), control);
    const controlRun = await runner(CONTROL_FILE);
    await rm(join(workdir, CONTROL_FILE), { force: true });
    const controlOutput = [controlRun.stdout, controlRun.stderr].filter(Boolean).join("\n");
    if (controlRun.timedOut || controlRun.exitCode !== 0) {
      return {
        ...unverified(
          "the isolated load control did not pass, so no result is trusted",
          1,
          CONTROL_FILE,
          control,
          controlOutput,
        ),
        controls: { load: false, intendedFailure: false },
        workdirRemoved: !options.keepWorkdir,
      };
    }

    const result = await verifyRegressionTest({
      ...options,
      root: workdir,
      testRoot: workdir,
      runner,
    });
    return {
      ...result,
      controls: { load: true, intendedFailure: result.status === "TEST_VERIFIED" },
      workdirRemoved: !options.keepWorkdir,
    };
  } finally {
    if (options.keepWorkdir) {
      log(`kept isolation directory ${workdir}`);
    } else {
      await rm(workdir, { recursive: true, force: true });
    }
  }
}
