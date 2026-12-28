import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import sqlocal from "sqlocal/vite";
import { defineConfig, type Plugin } from "vite";

import { themeDetectorScript } from "../../packages/ui/src/lib/theme-script.ts";
import {
  MAX_BODY_BYTES,
  assertWriteId,
  hostAllowed,
  inboxFile,
  originAllowed,
  tokensMatch,
} from "../../packages/write/guard.mjs";

// Required for sqlite-wasm's OPFS sync-access VFS (and SharedArrayBuffer).
const ISOLATION_HEADERS = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const themeScript = (): Plugin => ({
  name: "fiscode-theme-script",
  transformIndexHtml: () => [{ tag: "script", children: themeDetectorScript, injectTo: "head" }],
});

const writeToken = (): string => {
  if (process.env.FISCODE_WRITE_TOKEN) return process.env.FISCODE_WRITE_TOKEN;
  const dir = join(homedir(), ".config/fiscode");
  const file = join(dir, "write-token");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const token = randomBytes(24).toString("hex");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
};

// Local write API on the Vite origin. Node loads this config, so the guard
// helpers are plain JS. The SPA still asks before applying a queued write.
const localWriteApi = (token: string): Plugin => ({
  name: "fiscode-local-write-api",
  configureServer(server) {
    const root = process.env.FISCODE_INBOX ?? join(homedir(), ".local/share/fiscode");
    const inbox = join(root, "inbox");
    const applied = join(root, "inbox", "applied");
    const failed = join(root, "inbox", "failed");
    const ensure = () => {
      for (const dir of [inbox, applied, failed]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o700);
      }
    };
    const json = (res: import("node:http").ServerResponse, status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };
    console.log("[fiscode-write] local API requires the token in ~/.config/fiscode/write-token");
    server.middlewares.use((req, res, next) => {
      const url = req.url ?? "";
      if (!url.startsWith("/local-api/writes")) return next();
      const host = req.headers.host;
      if (!hostAllowed(host) || !originAllowed(req.headers.origin, host)) {
        return json(res, 403, { error: "host or origin not allowed" });
      }
      const auth = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (!tokensMatch(auth, token)) return json(res, 401, { error: "unauthorized" });

      if (req.method === "GET" && url.startsWith("/local-api/writes/pending")) {
        ensure();
        const writes: unknown[] = [];
        for (const name of readdirSync(inbox)
          .filter((n) => n.endsWith(".json"))
          .sort()) {
          try {
            writes.push(JSON.parse(readFileSync(join(inbox, name), "utf8")));
          } catch {
            renameSync(join(inbox, name), join(failed, name));
          }
        }
        return json(res, 200, { writes });
      }
      if (req.method === "POST" && url === "/local-api/writes") {
        const type = String(req.headers["content-type"] ?? "");
        if (!type.toLowerCase().startsWith("application/json")) {
          return json(res, 415, { error: "content-type must be application/json" });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BODY_BYTES) chunks.push(Buffer.from(chunk));
        });
        req.on("end", () => {
          if (size > MAX_BODY_BYTES) return json(res, 413, { error: "body too large" });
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
            assertWriteId(body.id);
            ensure();
            const file = inboxFile(inbox, body.id);
            writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
            chmodSync(file, 0o600);
            return json(res, 201, { ok: true, id: body.id, file });
          } catch (err) {
            return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
          }
        });
        return;
      }
      const ack = /^\/local-api\/writes\/([^/]+)\/ack$/.exec(url);
      if (req.method === "POST" && ack) {
        try {
          const id = assertWriteId(decodeURIComponent(ack[1]!));
          ensure();
          const from = inboxFile(inbox, id);
          if (existsSync(from)) {
            const dest = inboxFile(applied, id);
            renameSync(from, dest);
            chmodSync(dest, 0o600);
          }
          return json(res, 200, { ok: true });
        } catch (err) {
          return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return next();
    });
  },
});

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

export default defineConfig(({ command }) => {
  const token = command === "serve" ? writeToken() : "";
  return {
    define: {
      __BUILD_VERCEL_SHA__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA),
      __BUILD_GIT_SHA__: JSON.stringify(gitShortSha()),
      __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
      __FISCODE_WRITE_TOKEN__: JSON.stringify(token),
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
        routesDirectory: "./src/routes",
        generatedRouteTree: "./src/routeTree.gen.ts",
      }),
      viteReact(),
      themeScript(),
      ...(command === "serve" ? [localWriteApi(token)] : []),
    ],
  };
});
