import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { SimulationResult } from "./schemas";
import {
  isolationEnv,
  networkGuardSource,
  verifyInIsolation,
  verifyRegressionTest,
  type TestRun,
} from "./testVerifier";

const roots: string[] = [];

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "chaosmap-verify-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function simulation(expectedFailure?: string): SimulationResult {
  return {
    version: 1,
    chaosmapCommit: "abc",
    trigger: { kind: "fault", input: "duplicate-webhook" },
    hops: [
      {
        hop: 1,
        nodeId: "webhook:stripe",
        severity: "SILENT_CORRUPTION",
        mechanism: "duplicate delivery",
        ref: { file: "src/webhook.ts", startLine: 1, endLine: 2 },
      },
    ],
    regressionTest: {
      filename: "duplicate.chaosmap.test.ts",
      framework: "vitest",
      code: "expect(usage).toBe(6);",
      ...(expectedFailure ? { expectedFailure } : {}),
      targetRef: { file: "src/webhook.ts", startLine: 1, endLine: 2 },
    },
  };
}

function run(overrides: Partial<TestRun>): TestRun {
  return { exitCode: 1, stdout: "", stderr: "", timedOut: false, ...overrides };
}

describe("verifyRegressionTest", () => {
  it("verifies only when the expected assertion is reproduced", async () => {
    const root = await makeRoot();
    const result = await verifyRegressionTest({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => run({ stderr: "Error: usage limit exceeded for ws_1" }),
      timeoutMs: 1000,
    });
    expect(result.status).toBe("TEST_VERIFIED");
    expect(result.reason).toContain("usage limit exceeded");
  });

  it("fails closed when the failure is a different error", async () => {
    const root = await makeRoot();
    const result = await verifyRegressionTest({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => run({ stderr: "TypeError: cannot read properties of undefined" }),
      timeoutMs: 1000,
    });
    expect(result.status).toBe("UNVERIFIED");
    expect(result.reason).toContain("did not match");
  });

  it("fails closed when no expected failure is declared", async () => {
    const root = await makeRoot();
    const result = await verifyRegressionTest({
      root,
      simulation: simulation(),
      runner: async () => run({ stderr: "Error: something else" }),
      timeoutMs: 1000,
    });
    expect(result.status).toBe("UNVERIFIED");
    expect(result.reason).toContain("no expected failure");
  });

  it("reports an unexpected pass", async () => {
    const root = await makeRoot();
    const result = await verifyRegressionTest({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => run({ exitCode: 0 }),
      timeoutMs: 1000,
    });
    expect(result.status).toBe("UNEXPECTED_PASS");
  });

  it("fails closed on a timeout", async () => {
    const root = await makeRoot();
    const result = await verifyRegressionTest({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => run({ exitCode: null, timedOut: true }),
      timeoutMs: 1000,
    });
    expect(result.status).toBe("UNVERIFIED");
    expect(result.reason).toContain("timed out");
  });

  it("repairs setup errors before verifying", async () => {
    const root = await makeRoot();
    const outputs = [
      run({ stderr: 'Failed to resolve import "../src/x"' }),
      run({ stderr: "Error: usage limit exceeded" }),
    ];
    let index = 0;
    const result = await verifyRegressionTest({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => outputs[index++] ?? run({ stderr: "Error: usage limit exceeded" }),
      repair: async () => "expect(usage).toBe(6);",
      timeoutMs: 1000,
    });
    expect(result.status).toBe("TEST_VERIFIED");
    expect(result.attempts).toBe(2);
  });

  it("removes the temporary test file", async () => {
    const root = await makeRoot();
    await verifyRegressionTest({
      root,
      simulation: simulation("x"),
      runner: async () => run({ stderr: "Error: x" }),
      timeoutMs: 1000,
    });
    expect(await readdir(root)).toEqual([]);
  });
});

describe("isolation", () => {
  it("keeps only non-secret environment variables", () => {
    const env = isolationEnv({
      PATH: "/bin",
      HOME: "/home/demo",
      SUBQ_API_KEY: "should-not-leak",
      GITHUB_TOKEN: "should-not-leak",
    });
    expect(env.PATH).toBe("/bin");
    expect(env.HOME).toBe("/home/demo");
    expect(env.SUBQ_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(Object.values(env)).not.toContain("should-not-leak");
  });

  it("blocks fetch and socket connections in the test process", () => {
    const guard = networkGuardSource();
    expect(guard).toContain("globalThis.fetch");
    expect(guard).toContain("net.Socket.prototype.connect");
    expect(guard).toContain("http.request");
    expect(guard).toContain("https.request");
  });

  it("does not run the generated test when the control fails", async () => {
    const root = await makeRoot();
    let calls = 0;
    const result = await verifyInIsolation({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => {
        calls += 1;
        return run({ exitCode: 1, stderr: "control failed" });
      },
      timeoutMs: 1000,
    });
    expect(result.controls.passing).toBe(false);
    expect(result.status).toBe("UNVERIFIED");
    expect(calls).toBe(1);
  });

  it("verifies after a passing control", async () => {
    const root = await makeRoot();
    const outputs = [run({ exitCode: 0 }), run({ stderr: "Error: usage limit exceeded" })];
    let index = 0;
    const result = await verifyInIsolation({
      root,
      simulation: simulation("usage limit exceeded"),
      runner: async () => outputs[index++] ?? run({ stderr: "Error: usage limit exceeded" }),
      timeoutMs: 1000,
    });
    expect(result.controls).toEqual({ passing: true, failing: true });
    expect(result.status).toBe("TEST_VERIFIED");
  });
});
