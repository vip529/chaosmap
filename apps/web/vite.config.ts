import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, symlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const artifactsRoot = resolve(projectRoot, ".chaosmap");

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
}

function handleSource(url: URL, res: ServerResponse): void {
  const repo = url.searchParams.get("repo") ?? "";
  const file = url.searchParams.get("file") ?? "";
  const start = Number.parseInt(url.searchParams.get("start") ?? "", 10);
  const end = Number.parseInt(url.searchParams.get("end") ?? "", 10);
  if (!/^[\w.-]+$/.test(repo) || file.includes("..") || Number.isNaN(start) || Number.isNaN(end)) {
    sendJson(res, 400, { error: "invalid source request" });
    return;
  }
  const repoRoot = resolve(projectRoot, "fixtures", "repos", repo);
  const abs = resolve(repoRoot, file);
  if (!abs.startsWith(`${repoRoot}/`)) {
    sendJson(res, 400, { error: "invalid path" });
    return;
  }
  readFile(abs, "utf8")
    .then((content) => {
      const lines = content.split(/\r?\n/);
      const from = Math.max(1, start);
      const to = Math.min(lines.length, Math.max(from, end));
      const excerpt = lines
        .slice(from - 1, to)
        .map((line, index) => `${from + index}: ${line}`)
        .join("\n");
      sendJson(res, 200, { file, startLine: from, endLine: to, excerpt });
    })
    .catch(() => sendJson(res, 404, { error: "source file not found" }));
}

interface TraceJob {
  kind: "trace" | "map";
  status: "running" | "done" | "failed";
  log: string[];
  repo: string;
}

const jobs = new Map<string, TraceJob>();

function hasKey(): boolean {
  if (process.env.SUBQ_API_KEY) return true;
  const envFile = resolve(projectRoot, ".env");
  if (!existsSync(envFile)) return false;
  return /^SUBQ_API_KEY=\S+/m.test(readFileSync(envFile, "utf8"));
}

function traceableRepos(): string[] {
  const reposRoot = resolve(projectRoot, "fixtures", "repos");
  if (!existsSync(reposRoot)) return [];
  return readdirSync(reposRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .map((entry) => entry.name)
    .filter((name) => mapFor(name) !== null);
}

function mapFor(repo: string): string | null {
  const own = resolve(artifactsRoot, repo, "chaosmap.json");
  if (existsSync(own)) return own;
  const bundled = resolve(projectRoot, "replay", repo, "chaosmap.json");
  return existsSync(bundled) ? bundled : null;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

function runJob(id: string, job: TraceJob, args: string[]): void {
  jobs.set(id, job);
  const child = spawn(process.execPath, ["--import", "tsx", "packages/cli/src/index.ts", ...args], {
    cwd: projectRoot,
    env: process.env,
  });
  const onData = (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) job.log.push(line.trim());
    }
    job.log = job.log.slice(-40);
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("close", (code) => {
    const output = job.kind === "map" ? resolve(artifactsRoot, job.repo, "chaosmap.json") : resolve(artifactsRoot, id, "simulation.json");
    job.status = code === 0 && existsSync(output) ? "done" : "failed";
  });
}

function busy(): boolean {
  return [...jobs.values()].some((job) => job.status === "running");
}

function gitClone(url: string, target: string): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn("git", ["clone", "--depth", "1", url, target], { cwd: projectRoot });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString("utf8")));
    child.on("close", (code) => done(code === 0 ? null : err.trim().split("\n").pop() ?? "git clone failed"));
    child.on("error", () => done("git is not installed"));
  });
}

async function addRepository(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { source?: unknown };
  try {
    body = JSON.parse(await readBody(req)) as typeof body;
  } catch {
    sendJson(res, 400, { error: "invalid JSON" });
    return;
  }
  const source = typeof body.source === "string" ? body.source.trim().replace(/\/+$/, "") : "";
  const github = /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+?)(?:\.git)?$/.exec(source);
  const local = isAbsolute(source) && existsSync(source) && statSync(source).isDirectory();
  if (!github && !local) {
    sendJson(res, 400, { error: "Paste a GitHub URL (https://github.com/owner/repo) or the full path of a folder on this computer." });
    return;
  }
  if (!hasKey()) {
    sendJson(res, 400, { error: "Set SUBQ_API_KEY in .env to map a repository." });
    return;
  }
  if (busy()) {
    sendJson(res, 409, { error: "Another job is already running." });
    return;
  }
  const name = (github ? github[1]! : source.split("/").pop()!).replace(/[^\w.-]/g, "-");
  const target = resolve(projectRoot, "fixtures", "repos", name);
  if (existsSync(resolve(artifactsRoot, name, "chaosmap.json"))) {
    sendJson(res, 409, { error: `${name} is already mapped. Pick it from Repository.` });
    return;
  }
  await mkdir(resolve(projectRoot, "fixtures", "repos"), { recursive: true });
  if (!existsSync(target)) {
    if (github) {
      const failure = await gitClone(source, target);
      if (failure) {
        sendJson(res, 400, { error: `Could not download it: ${failure}` });
        return;
      }
    } else {
      await symlink(source, target);
    }
  }
  const id = `map-${Date.now().toString(36)}`;
  runJob(id, { kind: "map", status: "running", log: [`Reading all of ${name} with SubQ Savant`], repo: name }, [
    "map",
    `fixtures/repos/${name}`,
    "--out",
    resolve(artifactsRoot, name),
  ]);
  sendJson(res, 202, { id, repo: name });
}

async function startTrace(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: { repo?: unknown; fault?: unknown };
  try {
    body = JSON.parse(await readBody(req)) as typeof body;
  } catch {
    sendJson(res, 400, { error: "invalid JSON" });
    return;
  }
  const repo = typeof body.repo === "string" ? body.repo : "";
  const fault = typeof body.fault === "string" ? body.fault.trim() : "";
  if (!traceableRepos().includes(repo) || fault.length < 4 || fault.length > 400) {
    sendJson(res, 400, { error: "Describe the failure in a few words and pick a mapped repository." });
    return;
  }
  if (!hasKey()) {
    sendJson(res, 400, { error: "Set SUBQ_API_KEY in .env to run a live trace." });
    return;
  }
  if (busy()) {
    sendJson(res, 409, { error: "Another job is already running." });
    return;
  }
  const id = `run-${Date.now().toString(36)}`;
  const outDir = resolve(artifactsRoot, id);
  const mapDir = resolve(artifactsRoot, repo);
  await mkdir(outDir, { recursive: true });
  await copyFile(mapFor(repo) ?? "", resolve(outDir, "chaosmap.json"));
  if (existsSync(resolve(mapDir, "packed"))) await symlink(resolve(mapDir, "packed"), resolve(outDir, "packed"));
  runJob(id, { kind: "trace", status: "running", log: ["Reading the whole repository with SubQ Savant"], repo }, [
    "simulate",
    `fixtures/repos/${repo}`,
    "--fault",
    fault,
    "--graph",
    resolve(outDir, "chaosmap.json"),
    "--out",
    outDir,
  ]);
  sendJson(res, 202, { id });
}

function artifactApi(): Plugin {
  return {
    name: "chaosmap-artifacts",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (url.pathname === "/api/trace/capabilities") {
          sendJson(res, 200, { live: hasKey(), repos: traceableRepos() });
          return;
        }
        if (url.pathname === "/api/trace" && req.method === "POST") {
          void startTrace(req, res).catch((error: unknown) =>
            sendJson(res, 500, { error: error instanceof Error ? error.message : "trace failed to start" }),
          );
          return;
        }
        if (url.pathname === "/api/repos" && req.method === "POST") {
          void addRepository(req, res).catch((error: unknown) =>
            sendJson(res, 500, { error: error instanceof Error ? error.message : "could not add repository" }),
          );
          return;
        }
        if (url.pathname === "/api/artifacts/available") {
          const available = existsSync(artifactsRoot)
            ? readdirSync(artifactsRoot).filter(
                (name) =>
                  existsSync(resolve(artifactsRoot, name, "chaosmap.json")) &&
                  existsSync(resolve(artifactsRoot, name, "simulation.json")),
              )
            : [];
          sendJson(res, 200, available);
          return;
        }
        if (url.pathname.startsWith("/api/trace/")) {
          const job = jobs.get(url.pathname.slice("/api/trace/".length));
          if (!job) {
            sendJson(res, 404, { error: "unknown trace" });
            return;
          }
          sendJson(res, 200, job);
          return;
        }
        if (url.pathname === "/api/source") {
          handleSource(url, res);
          return;
        }
        if (!url.pathname.startsWith("/api/artifacts/")) {
          next();
          return;
        }
        const name = url.pathname.slice("/api/artifacts/".length);
        const repo = url.searchParams.get("repo") ?? "";
        const artifacts = new Set(["chaosmap", "simulation", "benchmark"]);
        if (!/^[\w.-]+$/.test(repo) || !artifacts.has(name)) {
          sendJson(res, 400, { error: "invalid artifact request" });
          return;
        }
        readFile(resolve(artifactsRoot, repo, `${name}.json`), "utf8")
          .then((data) => {
            res.setHeader("content-type", "application/json");
            res.end(data);
          })
          .catch(() => sendJson(res, 404, { error: `${name}.json not found for ${repo}` }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), artifactApi()],
  server: {
    port: 4321,
  },
});
