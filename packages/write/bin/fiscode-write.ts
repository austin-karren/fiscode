#!/usr/bin/env bun
// Local external writes. Never opens the browser OPFS sqlite file.
//   bun packages/write/bin/fiscode-write.ts <command> ...
import { createServer } from "node:http";
import { parseMoney } from "@fiscode/core";
import { newWriteId, parseWriteEnvelope, type WriteEnvelope, type WriteOp } from "@fiscode/db/repo";
import { enqueueWrite, listPendingWrites } from "../src/inbox.ts";
import { createWriteApp } from "../src/server.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const has = (name: string) => args.includes(name);

const usage = `usage:
  fiscode-write client --name <name> [--id <id>] [--inbox <dir>] [--api <url>]
  fiscode-write invoice --client <name> --amount <dollars> --issued <YYYY-MM-DD> --due <YYYY-MM-DD>
                       [--number <n>] [--method check] [--id <id>] [--inbox <dir>] [--api <url>]
  fiscode-write invoice-paid --number <n> --paid <YYYY-MM-DD> [--method check] [--inbox <dir>] [--api <url>]
  fiscode-write income --amount <dollars> --date <YYYY-MM-DD> [--client <name>] [--inbox <dir>] [--api <url>]
  fiscode-write expense --amount <dollars> --date <YYYY-MM-DD> --category <code>
                        [--section-179] [--placed-in-service <YYYY-MM-DD>] [--inbox <dir>] [--api <url>]
  fiscode-write pending [--inbox <dir>]
  fiscode-write serve [--inbox <dir>] [--port 3011]

Inbox defaults to FISCODE_INBOX, else ./fiscode-inbox.
API defaults to FISCODE_WRITE_API. When set, the envelope is POSTed there
instead of written to the inbox folder.
The web app merges pending writes on load. It never shares the live OPFS file.`;

const inboxRoot = () => flag("--inbox") ?? process.env.FISCODE_INBOX ?? "./fiscode-inbox";
const apiUrl = () => flag("--api") ?? process.env.FISCODE_WRITE_API;

const dollarsToCents = (raw: string | undefined, what: string): number => {
  if (!raw) throw new Error(`Missing ${what}`);
  const parsed = parseMoney(raw);
  if (!parsed.ok) throw new Error(`${what}: enter an amount like 300.00`);
  return parsed.cents;
};

const need = (value: string | undefined, what: string): string => {
  if (!value) throw new Error(`Missing ${what}.\n${usage}`);
  return value;
};

const envelope = (writes: WriteOp[]): WriteEnvelope =>
  parseWriteEnvelope({ v: 1, id: flag("--write-id") ?? newWriteId(), writes });

const submit = async (body: WriteEnvelope) => {
  const api = apiUrl();
  if (api) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (process.env.FISCODE_WRITE_TOKEN) {
      headers.authorization = `Bearer ${process.env.FISCODE_WRITE_TOKEN}`;
    }
    const res = await fetch(new URL("/local-api/writes", api), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(JSON.stringify(json));
    console.log(JSON.stringify(json));
    return;
  }
  const file = enqueueWrite(inboxRoot(), body);
  console.log(JSON.stringify({ ok: true, id: body.id, file }));
};

const command = args[0];
if (!command || command === "-h" || command === "--help") {
  console.log(usage);
  process.exit(command ? 0 : 1);
}

try {
  if (command === "client") {
    await submit(
      envelope([
        {
          op: "upsert_client",
          id: flag("--id"),
          name: need(flag("--name"), "--name"),
          type: flag("--type") ?? null,
          notes: flag("--notes") ?? null,
        },
      ]),
    );
  } else if (command === "invoice") {
    await submit(
      envelope([
        {
          op: "upsert_invoice",
          id: flag("--id"),
          number: flag("--number") ?? `INV-${need(flag("--issued"), "--issued").slice(0, 7)}-001`,
          clientName: need(flag("--client"), "--client"),
          amountCents: dollarsToCents(flag("--amount"), "--amount"),
          issuedDate: need(flag("--issued"), "--issued"),
          dueDate: need(flag("--due"), "--due"),
          paymentMethod: flag("--method") ?? "check",
          notes: flag("--notes") ?? null,
        },
      ]),
    );
  } else if (command === "invoice-paid") {
    await submit(
      envelope([
        {
          op: "mark_invoice_paid",
          number: need(flag("--number"), "--number"),
          paidDate: need(flag("--paid"), "--paid"),
          paymentMethod: flag("--method") ?? "check",
        },
      ]),
    );
  } else if (command === "income") {
    await submit(
      envelope([
        {
          op: "upsert_income",
          id: flag("--id"),
          date: need(flag("--date"), "--date"),
          amountCents: dollarsToCents(flag("--amount"), "--amount"),
          clientName: flag("--client"),
          description: flag("--description") ?? null,
        },
      ]),
    );
  } else if (command === "expense") {
    await submit(
      envelope([
        {
          op: "upsert_expense",
          id: flag("--id"),
          date: need(flag("--date"), "--date"),
          amountCents: dollarsToCents(flag("--amount"), "--amount"),
          category: need(flag("--category"), "--category"),
          description: flag("--description") ?? null,
          flagForSection179: has("--section-179"),
          placedInServiceDate: flag("--placed-in-service") ?? null,
        },
      ]),
    );
  } else if (command === "pending") {
    console.log(JSON.stringify(listPendingWrites(inboxRoot()), null, 2));
  } else if (command === "serve") {
    const port = Number(flag("--port") ?? process.env.FISCODE_WRITE_PORT ?? 3011);
    const app = createWriteApp(inboxRoot(), process.env.FISCODE_WRITE_TOKEN);
    console.log(`[fiscode-write] inbox ${inboxRoot()} on http://127.0.0.1:${port}`);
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
    throw new Error(`Unknown command ${command}.\n${usage}`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
