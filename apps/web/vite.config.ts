import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const projectRoot = fileURLToPath(new URL("../..", import.meta.url));
const artifactsRoot = resolve(projectRoot, ".chaosmap");

function artifactApi(): Plugin {
  return {
    name: "chaosmap-artifacts",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        if (!url.pathname.startsWith("/api/artifacts/")) {
          next();
          return;
        }
        const name = url.pathname.slice("/api/artifacts/".length);
        const repo = url.searchParams.get("repo") ?? "";
        if (!/^[\w.-]+$/.test(repo) || (name !== "chaosmap" && name !== "simulation")) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: "invalid artifact request" }));
          return;
        }
        readFile(resolve(artifactsRoot, repo, `${name}.json`), "utf8")
          .then((data) => {
            res.setHeader("content-type", "application/json");
            res.end(data);
          })
          .catch(() => {
            res.statusCode = 404;
            res.end(JSON.stringify({ error: `${name}.json not found for ${repo}` }));
          });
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
