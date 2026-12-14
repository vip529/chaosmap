import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { packRepository } from "./packer";

const roots: string[] = [];

async function makeRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "chaosmap-pack-"));
  roots.push(root);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, ".gitignore"), "ignored.log\n");
  await writeFile(join(root, "src", "app.ts"), "export const a = 1;\nexport const b = 2;\n");
  await writeFile(join(root, "src", "binary.ts"), Buffer.from([1, 0, 2]));
  await writeFile(join(root, "package-lock.json"), "{}");
  await writeFile(join(root, "ignored.log"), "nope");
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("packRepository", () => {
  it("packs source files with delimiters and line numbers", async () => {
    const root = await makeRepo();
    const result = await packRepository({ root, outDir: join(root, ".out") });
    expect(result.files.map((file) => file.path)).toEqual(["src/app.ts"]);
    expect(result.text).toContain("=== FILE: src/app.ts (L1-L2) ===");
    expect(result.text).toContain("1: export const a = 1;");
    expect(result.text).not.toContain("ignored.log");
    expect(result.commitSha).toBe("nogit");
  });

  it("stops at the token budget", async () => {
    const root = await makeRepo();
    const result = await packRepository({ root, outDir: join(root, ".out"), maxTokens: 5 });
    expect(result.truncated).toBe(true);
    expect(result.files).toHaveLength(0);
  });

  it("reuses the cached snapshot for the same commit and budget", async () => {
    const root = await makeRepo();
    const first = await packRepository({ root, outDir: join(root, ".out") });
    const second = await packRepository({ root, outDir: join(root, ".out") });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.estTokens).toBe(first.estTokens);
  });
});
