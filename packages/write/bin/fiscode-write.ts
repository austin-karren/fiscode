#!/usr/bin/env bun
// Local external writes. Never opens the browser OPFS sqlite file.
//   bun run write -- <command> ...      (from the repo root)
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline/promises";
import { run } from "../src/cli.ts";
import { createWriteApp } from "../src/server.ts";

const argv = process.argv.slice(2);

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
};

const confirm = async (question: string): Promise<boolean> => {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
};

const flagValue = (names: string[]): string | undefined => {
  for (const n of names) {
    const i = argv.indexOf(n);
    if (i >= 0 && argv[i + 1]) return argv[i + 1];
    const eq = argv.find((a) => a.startsWith(`${n}=`));
    if (eq) return eq.slice(n.length + 1);
  }
  return undefined;
};

if (argv[0] === "serve" && !argv.includes("--help") && !argv.includes("-h")) {
  const inbox = flagValue(["--inbox", "-i"]) ?? process.env.FISCODE_INBOX ?? "./fiscode-inbox";
  const port = Number(flagValue(["--port"]) ?? process.env.FISCODE_WRITE_PORT ?? 3011);
  const tokenFile = flagValue(["--token-file"]);
  let token = process.env.FISCODE_WRITE_TOKEN;
  if (tokenFile) token = readFileSync(tokenFile, "utf8").trim();
  let generated = false;
  if (!token) {
    token = randomBytes(24).toString("hex");
    generated = true;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`error: bad --port "${port}"`);
    process.exit(2);
  }
  const app = createWriteApp(inbox, token);
  console.log(`fiscode-write: inbox ${inbox} on http://127.0.0.1:${port}`);
  if (generated)
    console.log(
      `token: ${token}\n(export FISCODE_WRITE_TOKEN=<token> for clients, or pass --token-file)`,
    );
  createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
      const request = new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, {
        method: req.method,
        headers: req.headers as HeadersInit,
        body,
      });
      void Promise.resolve(app.fetch(request)).then(async (response) => {
        res.statusCode = response.status;
        response.headers.forEach((value, key) => res.setHeader(key, value));
        res.end(Buffer.from(await response.arrayBuffer()));
      });
    });
  }).listen(port, "127.0.0.1");
} else {
  process.exitCode = await run(argv, {
    out: (t) => console.log(t),
    err: (t) => console.error(t),
    isTTY: Boolean(process.stdout.isTTY),
    columns: process.stdout.columns || 80,
    env: process.env,
    now: () => new Date(),
    readStdin,
    confirm,
    fetch,
  });
}
