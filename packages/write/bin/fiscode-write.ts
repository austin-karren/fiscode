#!/usr/bin/env bun
// Local external writes. Never opens the browser OPFS sqlite file.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseMoney } from "@fiscode/core";
import { parseWriteEnvelope, type WriteEnvelope, type WriteOp } from "@fiscode/db/repo";
import { defaultInboxRoot, enqueueWrite, listPending } from "../src/inbox.ts";
import { createWriteApp } from "../src/server.ts";

const usage = `fiscode-write — queue a local write for fiscode. The app asks before applying it.

  bun run write -- client --name "Stott Plumbing"
  bun run write -- invoice --client "Stott Plumbing" --amount 300.00 --number INV-2026-12-001 --issued 2026-12-21 --due 2027-01-20
  bun run write -- invoice-paid --number INV-2026-12-001 --paid 2027-01-15
  bun run write -- income --amount 300.00 --date 2026-12-21 --client "Stott Plumbing"
  bun run write -- expense --amount 899.99 --date 2026-01-20 --category equipment --section-179
  bun run write -- pending
  bun run write -- serve

Flags: --inbox <dir>  --api <url>  --write-id <id>  --json  --dry-run
Inbox defaults to FISCODE_INBOX, else ~/.local/share/fiscode.
The same command queues the same write id, so a retry does not duplicate income.`;

const fail = (message: string, code = 2): never => {
  console.error(message);
  process.exit(code);
  throw new Error(message);
};

const textFlag = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const need = (value: unknown, what: string): string => {
  const text = textFlag(value);
  if (text) return text;
  return fail(`Missing ${what}`);
};

const dollarsToCents = (raw: string | undefined, what: string): number => {
  const parsed = parseMoney(need(raw, what));
  if (!parsed.ok) return fail(`${what}: enter an amount like 300.00`);
  return parsed.cents;
};

const stableId = (writes: WriteOp[], override: string | undefined): string => {
  if (override) return override;
  const hash = createHash("sha256").update(JSON.stringify(writes)).digest("hex").slice(0, 24);
  return `write_${hash}`;
};

const tokenPath = () => join(homedir(), ".config/fiscode/write-token");

const loadOrCreateToken = (): string => {
  if (process.env.FISCODE_WRITE_TOKEN) return process.env.FISCODE_WRITE_TOKEN;
  const file = tokenPath();
  mkdirSync(join(homedir(), ".config/fiscode"), { recursive: true, mode: 0o700 });
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const token = randomBytes(24).toString("hex");
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
};

const args = process.argv.slice(2);
const command = args[0];
if (!command || command === "-h" || command === "--help") {
  console.error(usage);
  process.exit(command ? 0 : 2);
}

let parsed: ReturnType<typeof parseArgs> | undefined;
try {
  parsed = parseArgs({
    args: args.slice(1),
    strict: true,
    allowPositionals: false,
    options: {
      name: { type: "string" },
      id: { type: "string" },
      type: { type: "string" },
      notes: { type: "string" },
      client: { type: "string" },
      amount: { type: "string" },
      issued: { type: "string" },
      due: { type: "string" },
      number: { type: "string" },
      method: { type: "string" },
      paid: { type: "string" },
      date: { type: "string" },
      description: { type: "string" },
      category: { type: "string" },
      "section-179": { type: "boolean" },
      "placed-in-service": { type: "string" },
      inbox: { type: "string" },
      api: { type: "string" },
      "write-id": { type: "string" },
      port: { type: "string" },
      json: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
if (!parsed) throw new Error("Could not read flags");

const flags = parsed.values;
if (flags.help) {
  console.error(usage);
  process.exit(0);
}

const inboxRoot = () => textFlag(flags.inbox) ?? defaultInboxRoot();
const apiUrl = () => textFlag(flags.api) ?? process.env.FISCODE_WRITE_API;
const asJson = Boolean(flags.json) || !process.stdout.isTTY;

const report = (body: unknown, summary: string) => {
  if (asJson) console.log(JSON.stringify(body));
  else console.log(summary);
};

const envelope = (writes: WriteOp[]): WriteEnvelope =>
  parseWriteEnvelope({ v: 1, id: stableId(writes, textFlag(flags["write-id"])), writes });

const submit = async (body: WriteEnvelope, summary: string) => {
  if (flags["dry-run"]) {
    report({ ok: true, dryRun: true, id: body.id, writes: body.writes }, `would queue ${summary}`);
    return;
  }
  const api = apiUrl();
  if (api) {
    const token = process.env.FISCODE_WRITE_TOKEN ?? loadOrCreateToken();
    let res: Response;
    try {
      res = await fetch(new URL("/local-api/writes", api), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch {
      return fail(`cannot reach ${api} — is the local write API running?`, 1);
    }
    const text = await res.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // keep text
    }
    if (res.status === 401) fail("unauthorized — set FISCODE_WRITE_TOKEN", 1);
    if (!res.ok) fail(typeof json === "string" ? json : JSON.stringify(json), 1);
    report(json, `queued ${summary} (${body.id})`);
    return;
  }
  const file = enqueueWrite(inboxRoot(), body);
  report({ ok: true, id: body.id, file }, `queued ${summary} (${body.id})`);
};

try {
  if (command === "client") {
    const name = need(flags.name, "--name");
    await submit(
      envelope([
        {
          op: "upsert_client",
          id: textFlag(flags.id),
          name,
          type: textFlag(flags.type) ?? null,
          notes: textFlag(flags.notes) ?? null,
        },
      ]),
      `client ${name}`,
    );
  } else if (command === "invoice") {
    const clientName = need(flags.client, "--client");
    const number = need(flags.number, "--number");
    const issuedDate = need(flags.issued, "--issued");
    const dueDate = need(flags.due, "--due");
    await submit(
      envelope([
        {
          op: "upsert_invoice",
          id: textFlag(flags.id),
          number,
          clientName,
          amountCents: dollarsToCents(textFlag(flags.amount), "--amount"),
          issuedDate,
          dueDate,
          paymentMethod: textFlag(flags.method) ?? "check",
          notes: textFlag(flags.notes) ?? null,
        },
      ]),
      `invoice ${number}`,
    );
  } else if (command === "invoice-paid") {
    const number = need(flags.number, "--number");
    const paidDate = need(flags.paid, "--paid");
    await submit(
      envelope([
        {
          op: "mark_invoice_paid",
          number,
          paidDate,
          paymentMethod: textFlag(flags.method) ?? "check",
        },
      ]),
      `payment ${number}`,
    );
  } else if (command === "income") {
    const date = need(flags.date, "--date");
    await submit(
      envelope([
        {
          op: "upsert_income",
          id: textFlag(flags.id),
          date,
          amountCents: dollarsToCents(textFlag(flags.amount), "--amount"),
          clientName: textFlag(flags.client),
          description: textFlag(flags.description) ?? null,
        },
      ]),
      `income ${flags.amount}`,
    );
  } else if (command === "expense") {
    const date = need(flags.date, "--date");
    const category = need(flags.category, "--category");
    await submit(
      envelope([
        {
          op: "upsert_expense",
          id: textFlag(flags.id),
          date,
          amountCents: dollarsToCents(textFlag(flags.amount), "--amount"),
          category,
          description: textFlag(flags.description) ?? null,
          flagForSection179: Boolean(flags["section-179"]),
          placedInServiceDate: textFlag(flags["placed-in-service"]) ?? null,
        },
      ]),
      `expense ${category}`,
    );
  } else if (command === "pending") {
    const listed = listPending(inboxRoot());
    if (asJson) console.log(JSON.stringify(listed));
    else {
      for (const write of listed.writes)
        console.log(`${write.id}  ${write.writes.map((w) => w.op).join(", ")}`);
      if (listed.failed.length) console.log(`failed: ${listed.failed.join(", ")}`);
      if (listed.writes.length === 0 && listed.failed.length === 0)
        console.log("no pending writes");
    }
  } else if (command === "serve") {
    const port = Number(textFlag(flags.port) ?? process.env.FISCODE_WRITE_PORT ?? 3011);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail("--port must be a port number");
    const token = loadOrCreateToken();
    const app = createWriteApp(inboxRoot(), token);
    console.error(`[fiscode-write] inbox ${inboxRoot()}`);
    console.error(`[fiscode-write] http://127.0.0.1:${port}`);
    console.error(`[fiscode-write] token ${token}`);
    console.error(
      `[fiscode-write] FISCODE_WRITE_API=http://127.0.0.1:${port} FISCODE_WRITE_TOKEN=...`,
    );
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const request = new Request(`http://127.0.0.1:${port}${req.url ?? "/"}`, {
          method: req.method,
          headers: req.headers as HeadersInit,
          body,
        });
        void Promise.resolve(app.fetch(request))
          .then(async (response) => {
            res.statusCode = response.status;
            response.headers.forEach((value, key) => res.setHeader(key, value));
            res.end(Buffer.from(await response.arrayBuffer()));
          })
          .catch((err: unknown) => {
            res.statusCode = 500;
            res.end(err instanceof Error ? err.message : String(err));
          });
      });
    });
    server.listen(port, "127.0.0.1");
    const stop = () => server.close(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } else {
    fail(`Unknown command ${command}.\n${usage}`);
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err), 1);
}
