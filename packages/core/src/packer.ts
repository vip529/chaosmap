import { execFile } from "node:child_process";
import { readFile, readdir, stat, mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import ignore, { type Ignore } from "ignore";

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".vercel",
  ".netlify",
  "coverage",
  ".nyc_output",
  "out",
  "vendor",
  ".cache",
  ".idea",
  ".vscode",
  "tmp",
  ".tmp",
]);

const SKIP_FILE_PATTERNS = [
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/,
  /\.min\.(js|css)$/,
  /\.map$/,
  /\.(png|jpe?g|gif|webp|avif|ico|icns|svg|woff2?|ttf|otf|eot|mp3|mp4|mov|webm|zip|gz|tgz|tar|pdf|lockb?)$/i,
];

const CODE_EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const DATA_EXTS = new Set([".prisma", ".sql", ".graphql", ".gql"]);
const CONFIG_EXTS = new Set([".json", ".yml", ".yaml", ".toml"]);
const ALLOWED_EXTS = new Set([...CODE_EXTS, ...DATA_EXTS, ...CONFIG_EXTS]);

const MAX_FILE_BYTES = 400_000;
const CHARS_PER_TOKEN = 4;

export interface PackOptions {
  root: string;
  maxTokens?: number;
  outDir?: string;
  force?: boolean;
}

export interface PackedFile {
  path: string;
  lines: number;
  bytes: number;
  estTokens: number;
}

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface PackResult {
  repo: string;
  commitSha: string;
  maxTokens: number | null;
  files: PackedFile[];
  skipped: SkippedFile[];
  text: string;
  totalBytes: number;
  totalLines: number;
  estTokens: number;
  truncated: boolean;
  snapshotPath?: string;
  metaPath?: string;
  cached: boolean;
}

type PackMeta = Omit<PackResult, "text" | "cached" | "snapshotPath" | "metaPath">;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

async function getCommitSha(root: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
    return stdout.trim();
  } catch {
    return "nogit";
  }
}

async function loadIgnore(root: string): Promise<Ignore> {
  const ig = ignore();
  try {
    ig.add(await readFile(join(root, ".gitignore"), "utf8"));
  } catch {
    return ig;
  }
  return ig;
}

function priority(path: string): number {
  const ext = extname(path).toLowerCase();
  let score = 100;
  if (/^(src|app|packages|apps|server|lib)\//.test(path)) score -= 30;
  if (/(^|\/)(test|tests|__tests__|spec|e2e|fixtures?|examples?|docs?)\//.test(path)) score += 40;
  if (CODE_EXTS.has(ext)) score -= 10;
  if (DATA_EXTS.has(ext)) score -= 5;
  if (CONFIG_EXTS.has(ext)) score += 10;
  if (path === "README.md") score -= 20;
  return score;
}

async function walk(root: string, ig: Ignore): Promise<string[]> {
  const files: string[] = [];
  async function visit(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(root, abs).split(sep).join("/");
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (ig.ignores(`${rel}/`)) continue;
        await visit(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (ig.ignores(rel)) continue;
      const ext = extname(entry.name).toLowerCase();
      if (!ALLOWED_EXTS.has(ext) && rel !== "README.md") continue;
      if (SKIP_FILE_PATTERNS.some((pattern) => pattern.test(rel))) continue;
      files.push(rel);
    }
  }
  await visit(root);
  return files;
}

export async function packRepository(options: PackOptions): Promise<PackResult> {
  const root = options.root;
  const outDir = options.outDir ?? join(root, ".chaosmap");
  const repo = basename(root);
  const commitSha = await getCommitSha(root);
  const maxTokens = options.maxTokens ?? null;
  const snapshotPath = join(outDir, "packed", `${commitSha}.txt`);
  const metaPath = join(outDir, "packed", `${commitSha}.meta.json`);

  if (!options.force) {
    try {
      const meta = JSON.parse(await readFile(metaPath, "utf8")) as PackMeta;
      if (meta.maxTokens === maxTokens) {
        const text = await readFile(snapshotPath, "utf8");
        return { ...meta, text, snapshotPath, metaPath, cached: true };
      }
    } catch {
      // cache miss, repack
    }
  }

  const ig = await loadIgnore(root);
  const skipped: SkippedFile[] = [];
  const candidates = (await walk(root, ig)).sort(
    (a, b) => priority(a) - priority(b) || a.localeCompare(b),
  );

  const chunks: string[] = [];
  const files: PackedFile[] = [];
  let totalBytes = 0;
  let totalLines = 0;
  let estTokens = 0;
  let truncated = false;
  const limit = maxTokens ?? Number.POSITIVE_INFINITY;

  for (const rel of candidates) {
    const abs = join(root, rel);
    const info = await stat(abs);
    if (info.size > MAX_FILE_BYTES) {
      skipped.push({ path: rel, reason: "too large" });
      continue;
    }
    const buffer = await readFile(abs);
    if (buffer.includes(0)) {
      skipped.push({ path: rel, reason: "binary" });
      continue;
    }
    const lines = buffer.toString("utf8").split(/\r?\n/);
    if (lines[lines.length - 1] === "") lines.pop();
    const numbered = lines.map((line, index) => `${index + 1}: ${line}`).join("\n");
    const chunk = `=== FILE: ${rel} (L1-L${lines.length}) ===\n${numbered}`;
    const chunkTokens = estimateTokens(chunk) + 2;
    if (estTokens + chunkTokens > limit) {
      truncated = true;
      skipped.push({ path: rel, reason: "token budget" });
      continue;
    }
    chunks.push(chunk);
    files.push({ path: rel, lines: lines.length, bytes: info.size, estTokens: chunkTokens });
    estTokens += chunkTokens;
    totalBytes += info.size;
    totalLines += lines.length;
  }

  const text = chunks.join("\n\n");
  const meta: PackMeta = {
    repo,
    commitSha,
    maxTokens,
    files,
    skipped,
    totalBytes,
    totalLines,
    estTokens,
    truncated,
  };

  await mkdir(join(outDir, "packed"), { recursive: true });
  await writeFile(snapshotPath, `${text}\n`);
  await writeFile(metaPath, JSON.stringify(meta, null, 2));

  return { ...meta, text, snapshotPath, metaPath, cached: false };
}
