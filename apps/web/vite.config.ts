import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import sqlocal from "sqlocal/vite";
import { defineConfig, type Plugin } from "vite";

import { themeDetectorScript } from "../../packages/ui/src/lib/theme-script.ts";

// Required for sqlite-wasm's OPFS sync-access VFS (and SharedArrayBuffer).
const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// Inlines the theme script into <head>, so the right theme class is on <html>
// before the first paint. An inline script (not a module) runs synchronously.
const themeScript = (): Plugin => ({
  name: "fiscode-theme-script",
  transformIndexHtml: () => [{ tag: "script", children: themeDetectorScript, injectTo: "head" }],
});

// Local write API on the Vite origin. Node loads this config, so it uses fs
// only and does not import workspace TypeScript. The SPA validates again on ingest.
const localWriteApi = (): Plugin => ({
  name: "fiscode-local-write-api",
  configureServer(server) {
    const root = process.env.FISCODE_INBOX ?? "./fiscode-inbox";
    const inbox = join(root, "inbox");
    const applied = join(root, "inbox", "applied");
    const ensure = () => {
      mkdirSync(inbox, { recursive: true });
      mkdirSync(applied, { recursive: true });
    };
    const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "";
      if (!url.startsWith("/local-api/writes")) return next();
      if (req.method === "GET" && url.startsWith("/local-api/writes/pending")) {
        ensure();
        const writes = readdirSync(inbox)
          .filter((name) => name.endsWith(".json"))
          .sort()
          .map((name) => JSON.parse(readFileSync(join(inbox, name), "utf8")));
        return json(res, 200, { writes });
      }
      if (req.method === "POST" && url === "/local-api/writes") {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        req.on("end", () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              v?: number;
              id?: string;
              writes?: unknown[];
            };
            if (
              body.v !== 1 ||
              !body.id ||
              !Array.isArray(body.writes) ||
              body.writes.length === 0
            ) {
              return json(res, 400, { error: "Expected { v: 1, id, writes }" });
            }
            ensure();
            const file = join(inbox, `${body.id}.json`);
            writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, "utf8");
            return json(res, 201, { ok: true, id: body.id, file });
          } catch (err) {
            return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
        });
        return;
      }
      const ack = /^\/local-api\/writes\/([^/]+)\/ack$/.exec(url);
      if (req.method === "POST" && ack) {
        ensure();
        const id = decodeURIComponent(ack[1]!);
        const from = join(inbox, `${id}.json`);
        if (existsSync(from)) renameSync(from, join(applied, `${id}.json`));
        return json(res, 200, { ok: true });
      }
      return next();
    });
  },
});

// `git rev-parse --short HEAD`; undefined when git or a repo is missing (e.g. a Docker build).
const gitShortSha = (): string | undefined => {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
};

export default defineConfig({
  define: {
    __BUILD_VERCEL_SHA__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA),
    __BUILD_GIT_SHA__: JSON.stringify(gitShortSha()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  server: {
    port: 3001,
    headers: ISOLATION_HEADERS,
  },
  preview: {
    headers: ISOLATION_HEADERS,
  },
  optimizeDeps: {
    exclude: ["sqlocal"],
  },
  resolve: {
    tsconfigPaths: true,
  },
  plugins: [
    sqlocal(),
    tailwindcss(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      // Routes live under src/routes; output the tree next to them.
      routesDirectory: "./src/routes",
      generatedRouteTree: "./src/routeTree.gen.ts",
    }),
    viteReact(),
    themeScript(),
    localWriteApi(),
  ],
});
