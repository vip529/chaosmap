import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { resolve } from "node:path";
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

function artifactApi(): Plugin {
  return {
    name: "chaosmap-artifacts",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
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
