import { execFileSync } from "node:child_process";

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
  ],
});
