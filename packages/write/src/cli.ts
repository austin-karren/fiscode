import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseMoney } from "@fiscode/core";
import { newWriteId, parseWriteEnvelope, type WriteEnvelope, type WriteOp } from "@fiscode/db/repo";
import { parseArgs, UsageError, type FlagSpec, type Parsed } from "./args.ts";
import {
  addDays,
  daysBetween,
  isoToday,
  isRealDate,
  money,
  paint,
  renderTable,
  truncate,
  wantColor,
  type Column,
} from "./format.ts";
import { enqueueWrite, listAppliedWrites, listPendingWrites } from "./inbox.ts";

export type Io = {
  out: (text: string) => void;
  err: (text: string) => void;
  isTTY: boolean;
  columns: number;
  env: Record<string, string | undefined>;
  now: () => Date;
  readStdin: () => Promise<string>;
  confirm: (question: string) => Promise<boolean>;
  fetch: typeof fetch;
};

const SPEC: FlagSpec = {
  value: {
    client: "c",
    amount: "a",
    date: "d",
    on: "",
    issued: "",
    due: "",
    number: "n",
    method: "",
    notes: "",
    category: "",
    description: "",
    type: "",
    inbox: "i",
    api: "",
    "write-id": "",
    "placed-in-service": "",
  },
  bool: {
    json: "j",
    yes: "y",
    "dry-run": "",
    plain: "",
    "section-179": "",
    help: "h",
  },
};

const HELP_TOP = `fiscode-write — queue writes for fiscode without touching the browser database

usage: fiscode-write <command> [args] [flags]

commands:
  invoice add <client> <amount>   queue a new invoice
  invoice pay <number>            mark an invoice paid
  invoice list                    invoices with status and totals
  client add <name>               queue a client
  client list                     clients in the inbox
  income add <amount>             queue income
  income list                     income in the inbox
  expense add <amount>            queue an expense (--category required)
  expense list                    expenses in the inbox
  list                            every queued write (id, op, summary, status)
  apply [file|-]                  queue a whole envelope from a file or stdin
  serve                           run the local inbox API
  completion bash|zsh|fish        print a shell completion script

global flags:
  -i, --inbox <dir>   inbox folder (FISCODE_INBOX, else ./fiscode-inbox)
      --api <url>     POST to this API instead of the folder (FISCODE_WRITE_API)
  -j, --json          compact JSON output (always used when piped, for writes)
  -y, --yes           skip the confirmation prompt (never prompted when piped)
      --dry-run       show what would be queued, change nothing
      --plain         lists: tab-separated, raw cents (default when piped)
  -h, --help          help for a command

Amounts: 300, 300.00, $1,250.50. Dates: YYYY-MM-DD. Run \`fiscode-write <command> --help\`.
Exit codes: 0 ok, 1 runtime or I/O failure, 2 usage or validation error.
Same command twice queues one write (ids derive from the content); use --write-id to force one.`;

const HELP: Record<string, string> = {
  "invoice add": `fiscode-write invoice add <client> <amount> [flags]

  -d, --issued <date>   issue date (default today)
      --due <date>      due date (default issued + 30 days)
  -n, --number <n>      invoice number (default next free INV-YYYY-MM-NNN; never overwrites one)
      --method <m>      payment method (default check)
      --notes <text>

example:
  fiscode-write invoice add "Stott Plumbing" 300 --due 2027-01-20`,
  "invoice pay": `fiscode-write invoice pay <number> [flags]

  -d, --on <date>       payment date (default today)
      --method <m>      payment method (default check)

example:
  fiscode-write invoice pay INV-2026-12-001 --on 2027-01-15`,
  "invoice list": `fiscode-write invoice list [--json | --plain]

Invoices in the inbox (queued and applied) with status, a total, and what is outstanding.

example:
  fiscode-write invoice list`,
  "client add": `fiscode-write client add <name> [--type <t>] [--notes <text>]

example:
  fiscode-write client add "Stott Plumbing"`,
  "client list": `fiscode-write client list [--json | --plain]`,
  "income add": `fiscode-write income add <amount> [flags]

  -c, --client <name>
  -d, --on <date>       date (default today)
      --description <text>

example:
  fiscode-write income add 300 --client "Stott Plumbing" --on 2026-12-21`,
  "income list": `fiscode-write income list [--json | --plain]`,
  "expense add": `fiscode-write expense add <amount> --category <code> [flags]

      --category <code> required, e.g. equipment
  -d, --on <date>       date (default today)
      --description <text>
      --section-179     flag for Section 179
      --placed-in-service <date>

example:
  fiscode-write expense add 899.99 --category equipment --section-179`,
  "expense list": `fiscode-write expense list [--json | --plain]`,
  list: `fiscode-write list [--json | --plain]

Every queued write: id, op, summary, status (pending or applied).`,
  apply: `fiscode-write apply [file|-]

Queue a ready-made envelope ({"v":1,"id":...,"writes":[...]}). "-" reads stdin.

example:
  fiscode-write apply < envelope.json`,
  serve: `fiscode-write serve [--inbox <dir>] [--port 3011]

Local inbox API on 127.0.0.1. Set FISCODE_WRITE_TOKEN to require a bearer token.`,
  completion: `fiscode-write completion bash|zsh|fish

example:
  fiscode-write completion bash > ~/.local/share/bash-completion/completions/fiscode-write`,
};

const COMMANDS = ["invoice", "client", "income", "expense", "list", "apply", "serve", "completion"];
const SUBS: Record<string, string[]> = {
  invoice: ["add", "pay", "list"],
  client: ["add", "list"],
  income: ["add", "list"],
  expense: ["add", "list"],
};

export const completionScript = (shell: string): string => {
  const subs = Object.entries(SUBS)
    .map(([c, s]) => `${c}:${s.join(",")}`)
    .join(" ");
  if (shell === "bash") {
    return `_fiscode_write() {
  local cur=\${COMP_WORDS[COMP_CWORD]}
  if [ "$COMP_CWORD" -eq 1 ]; then COMPREPLY=($(compgen -W "${COMMANDS.join(" ")}" -- "$cur")); return; fi
  local e
  for e in ${subs}; do
    if [ "\${e%%:*}" = "\${COMP_WORDS[1]}" ] && [ "$COMP_CWORD" -eq 2 ]; then
      COMPREPLY=($(compgen -W "$(echo "\${e#*:}" | tr , ' ')" -- "$cur")); return
    fi
  done
  COMPREPLY=($(compgen -W "--json --yes --dry-run --plain --inbox --api --help" -- "$cur"))
}
complete -F _fiscode_write fiscode-write`;
  }
  if (shell === "zsh") {
    return `#compdef fiscode-write
_arguments '1: :(${COMMANDS.join(" ")})' '2: :(add pay list)' '*: :(--json --yes --dry-run --plain --inbox --api --help)'`;
  }
  if (shell === "fish") {
    return [
      `complete -c fiscode-write -f -n __fish_use_subcommand -a "${COMMANDS.join(" ")}"`,
      ...Object.entries(SUBS).map(
        ([c, s]) =>
          `complete -c fiscode-write -f -n "__fish_seen_subcommand_from ${c}" -a "${s.join(" ")}"`,
      ),
    ].join("\n");
  }
  throw new UsageError("completion: choose bash, zsh or fish");
};

// ─── helpers ────────────────────────────────────────────────────────────────
class RuntimeError extends Error {}

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as object).sort(([a], [b]) => a.localeCompare(b)))
      : val,
  );

/** Same content, same id: re-running a command is a no-op once the app has applied it. */
export const deterministicWriteId = (writes: WriteOp[]): string =>
  `write_${createHash("sha256").update(stable(writes)).digest("hex").slice(0, 16)}`;

const cents = (raw: string | undefined, what: string): number => {
  if (!raw) throw new UsageError(`missing ${what}`);
  const p = parseMoney(raw);
  if (!p.ok) throw new UsageError(`${what}: "${raw}" is not an amount. Try 300 or 300.00`);
  if (p.cents <= 0) throw new UsageError(`${what} must be more than zero`);
  return p.cents;
};

const date = (raw: string | undefined, what: string, fallback: string): string => {
  const v = raw ?? fallback;
  if (!isRealDate(v)) throw new UsageError(`${what}: "${v}" is not a date. Use YYYY-MM-DD`);
  return v;
};

type InvoiceView = {
  number: string;
  client: string;
  issued: string;
  due: string;
  amountCents: number;
  status: "unpaid" | "overdue" | "paid" | "void";
  overdueDays: number;
};

type Entry = { env: WriteEnvelope; applied: boolean };

const readAll = (root: string): Entry[] => [
  ...listAppliedWrites(root).map((env) => ({ env, applied: true })),
  ...safePending(root).map((env) => ({ env, applied: false })),
];

const safePending = (root: string): WriteEnvelope[] => {
  try {
    return listPendingWrites(root);
  } catch (err) {
    throw new RuntimeError(
      `cannot read inbox ${root}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

const ops = (entries: Entry[]) => entries.flatMap((e) => e.env.writes);

export const invoiceViews = (writes: WriteOp[], today: string): InvoiceView[] => {
  const paid = new Set<string>();
  for (const w of writes) if (w.op === "mark_invoice_paid" && w.number) paid.add(w.number);
  const byNumber = new Map<string, InvoiceView>();
  for (const w of writes) {
    if (w.op !== "upsert_invoice") continue;
    let status: InvoiceView["status"] = "unpaid";
    let overdueDays = 0;
    if (w.status === "void") status = "void";
    else if (w.status === "paid" || paid.has(w.number)) status = "paid";
    else if (w.dueDate < today) {
      status = "overdue";
      overdueDays = daysBetween(w.dueDate, today);
    }
    byNumber.set(w.number, {
      number: w.number,
      client: w.clientName ?? w.clientId ?? "",
      issued: w.issuedDate,
      due: w.dueDate,
      amountCents: w.amountCents,
      status,
      overdueDays,
    });
  }
  return [...byNumber.values()].sort((a, b) => b.number.localeCompare(a.number));
};

export const nextInvoiceNumber = (writes: WriteOp[], issued: string): string => {
  const prefix = `INV-${issued.slice(0, 7)}-`;
  let max = 0;
  for (const w of writes) {
    if (w.op === "upsert_invoice" && w.number.startsWith(prefix)) {
      const n = Number(w.number.slice(prefix.length));
      if (Number.isInteger(n) && n > max) max = n;
    }
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
};

const opSummary = (w: WriteOp): string => {
  switch (w.op) {
    case "upsert_client":
      return `client ${w.name}`;
    case "upsert_invoice":
      return `invoice ${w.number} · ${w.clientName ?? w.clientId ?? "?"} · ${money(w.amountCents)} · due ${w.dueDate}`;
    case "mark_invoice_paid":
      return `paid ${w.number ?? w.id ?? "?"} · ${w.paidDate}`;
    case "upsert_income":
      return `income ${money(w.amountCents)} · ${w.clientName ?? "no client"} · ${w.date}`;
    case "upsert_expense":
      return `expense ${money(w.amountCents)} · ${w.category} · ${w.date}`;
  }
};

// ─── the runner ─────────────────────────────────────────────────────────────
export const run = async (argv: string[], io: Io): Promise<number> => {
  const json = (v: unknown) => io.out(JSON.stringify(v));
  let wantsJson = false;
  try {
    const p = parseArgs(argv, SPEC);
    wantsJson = p.bools.has("json");
    const [cmd, maybeSub] = p.positionals;
    const sub = cmd && SUBS[cmd] ? maybeSub : undefined;
    const key = sub ? `${cmd} ${sub}` : (cmd ?? "");
    const rest = p.positionals.slice(sub ? 2 : 1);

    if (!cmd) {
      (p.bools.has("help") ? io.out : io.err)(HELP_TOP);
      return p.bools.has("help") ? 0 : 2;
    }
    if (cmd === "help") {
      io.out(HELP[p.positionals.slice(1).join(" ")] ?? HELP_TOP);
      return 0;
    }
    if (!COMMANDS.includes(cmd)) {
      throw new UsageError(`unknown command "${cmd}". Commands: ${COMMANDS.join(", ")}`);
    }
    if (p.bools.has("help")) {
      io.out(HELP[key] ?? (cmd in SUBS ? subHelp(cmd) : HELP_TOP));
      return 0;
    }
    if (cmd in SUBS && !sub) {
      throw new UsageError(
        `${cmd} needs a subcommand: ${SUBS[cmd]!.join(" | ")}. Try: fiscode-write ${cmd} --help`,
      );
    }
    if (sub && !SUBS[cmd]!.includes(sub)) {
      throw new UsageError(`unknown subcommand "${cmd} ${sub}". Use: ${SUBS[cmd]!.join(" | ")}`);
    }

    const inbox = p.values.get("inbox") ?? io.env.FISCODE_INBOX ?? "./fiscode-inbox";
    const today = isoToday(io.now());
    const v = (n: string) => p.values.get(n);
    const noExtra = (max: number) => {
      if (rest.length > max) throw new UsageError(`unexpected argument "${rest[max]}"`);
    };
    const plain = p.bools.has("plain") || (!io.isTTY && !p.bools.has("json"));
    const listOut = <T>(
      rows: T[],
      cols: Column<T>[],
      raw: (r: T) => (string | number)[],
      empty: string,
      footers?: (rows: T[]) => Array<Record<number, string>>,
      extra?: (rows: T[]) => string[],
    ) => {
      if (p.bools.has("json")) return json(rows);
      if (plain) {
        if (rows.length) io.out(rows.map((r) => raw(r).join("\t")).join("\n"));
        return;
      }
      if (!rows.length) return io.out(empty);
      const color = wantColor(io.isTTY, io.env);
      io.out(renderTable(cols, rows, { columns: io.columns || 80, color }, footers?.(rows)));
      for (const l of extra?.(rows) ?? []) io.out(l);
    };

    // ─ reads
    if (key === "list") {
      noExtra(0);
      const rows = readAll(inbox).flatMap((e) =>
        e.env.writes.map((w) => ({
          id: e.env.id,
          op: w.op,
          summary: opSummary(w),
          status: e.applied ? "applied" : "pending",
        })),
      );
      listOut(
        rows,
        [
          { header: "ID", get: (r) => r.id },
          { header: "OP", get: (r) => r.op },
          { header: "SUMMARY", shrink: true, get: (r) => r.summary },
          {
            header: "STATUS",
            get: (r) => r.status,
            color: (r) => (r.status === "applied" ? "green" : "yellow"),
          },
        ],
        (r) => [r.id, r.op, r.summary, r.status],
        'Nothing queued. Add something: fiscode-write client add "Stott Plumbing"',
      );
      return 0;
    }
    if (key === "invoice list") {
      noExtra(0);
      const rows = invoiceViews(ops(readAll(inbox)), today);
      listOut(
        rows,
        [
          { header: "NUMBER", get: (r) => r.number },
          { header: "CLIENT", shrink: true, get: (r) => r.client },
          { header: "ISSUED", get: (r) => r.issued },
          { header: "DUE", get: (r) => r.due },
          {
            header: "STATUS",
            get: (r) => (r.status === "overdue" ? `overdue ${r.overdueDays}d` : r.status),
            color: (r) =>
              r.status === "overdue"
                ? "red"
                : r.status === "unpaid"
                  ? "yellow"
                  : r.status === "paid"
                    ? "green"
                    : undefined,
          },
          { header: "AMOUNT", align: "right", get: (r) => money(r.amountCents) },
        ],
        (r) => [r.number, r.client, r.issued, r.due, r.status, r.amountCents],
        'No invoices yet. Add one: fiscode-write invoice add "Client" 300 --due 2027-01-20',
        (rs) => [{ 4: "TOTAL", 5: money(rs.reduce((s, r) => s + r.amountCents, 0)) }],
        (rs) => {
          const out = rs
            .filter((r) => r.status === "unpaid" || r.status === "overdue")
            .reduce((s, r) => s + r.amountCents, 0);
          return [
            `outstanding (unpaid + overdue): ${money(out)}`.padStart(
              io.columns > 0 ? Math.min(io.columns, 100) : 80,
            ),
          ];
        },
      );
      return 0;
    }
    if (key === "client list") {
      noExtra(0);
      const seen = new Map<string, { name: string; type: string; notes: string }>();
      for (const w of ops(readAll(inbox))) {
        if (w.op === "upsert_client") {
          seen.set(w.name, { name: w.name, type: w.type ?? "", notes: w.notes ?? "" });
        }
      }
      listOut(
        [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)),
        [
          { header: "NAME", get: (r) => r.name },
          { header: "TYPE", get: (r) => r.type },
          { header: "NOTES", shrink: true, get: (r) => r.notes },
        ],
        (r) => [r.name, r.type, r.notes],
        'No clients yet. Add one: fiscode-write client add "Stott Plumbing"',
      );
      return 0;
    }
    if (key === "income list") {
      noExtra(0);
      const rows = ops(readAll(inbox))
        .flatMap((w) =>
          w.op === "upsert_income"
            ? [
                {
                  date: w.date,
                  client: w.clientName ?? "",
                  description: w.description ?? "",
                  amountCents: w.amountCents,
                },
              ]
            : [],
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      listOut(
        rows,
        [
          { header: "DATE", get: (r) => r.date },
          { header: "CLIENT", shrink: true, get: (r) => r.client },
          { header: "DESCRIPTION", shrink: true, get: (r) => r.description },
          { header: "AMOUNT", align: "right", get: (r) => money(r.amountCents) },
        ],
        (r) => [r.date, r.client, r.description, r.amountCents],
        'No income yet. Add some: fiscode-write income add 300 --client "Stott Plumbing"',
        (rs) => [{ 2: "TOTAL", 3: money(rs.reduce((s, r) => s + r.amountCents, 0)) }],
      );
      return 0;
    }
    if (key === "expense list") {
      noExtra(0);
      const rows = ops(readAll(inbox))
        .flatMap((w) =>
          w.op === "upsert_expense"
            ? [
                {
                  date: w.date,
                  category: w.category,
                  description: w.description ?? "",
                  amountCents: w.amountCents,
                },
              ]
            : [],
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      listOut(
        rows,
        [
          { header: "DATE", get: (r) => r.date },
          { header: "CATEGORY", get: (r) => r.category },
          { header: "DESCRIPTION", shrink: true, get: (r) => r.description },
          { header: "AMOUNT", align: "right", get: (r) => money(r.amountCents) },
        ],
        (r) => [r.date, r.category, r.description, r.amountCents],
        "No expenses yet. Add one: fiscode-write expense add 899.99 --category equipment",
        (rs) => [{ 2: "TOTAL", 3: money(rs.reduce((s, r) => s + r.amountCents, 0)) }],
      );
      return 0;
    }
    if (key === "completion") {
      io.out(completionScript(rest[0] ?? ""));
      return 0;
    }
    if (key === "serve") {
      throw new RuntimeError("serve is handled by the bin entrypoint");
    }

    // ─ writes
    let envelope: WriteEnvelope;
    let label: string;
    if (key === "apply") {
      noExtra(1);
      const src = rest[0] ?? "-";
      let text: string;
      if (src === "-") text = await io.readStdin();
      else {
        if (!existsSync(src)) throw new UsageError(`no such file: ${src}`);
        text = readFileSync(src, "utf8");
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new UsageError("envelope is not valid JSON");
      }
      envelope = parseEnvelope(raw);
      label = `${envelope.writes.length} write(s)`;
    } else {
      const existing = ops(readAll(inbox));
      let write: WriteOp;
      if (key === "client add") {
        noExtra(1);
        const name = rest[0];
        if (!name)
          throw new UsageError(
            'missing <name>. Example: fiscode-write client add "Stott Plumbing"',
          );
        write = { op: "upsert_client", name, type: v("type") ?? null, notes: v("notes") ?? null };
        label = `client ${name}`;
      } else if (key === "invoice add") {
        noExtra(2);
        const client = rest[0] ?? v("client");
        if (!client)
          throw new UsageError(
            'missing <client>. Example: fiscode-write invoice add "Stott Plumbing" 300',
          );
        const amountCents = cents(rest[1] ?? v("amount"), "amount");
        const issuedDate = date(v("issued") ?? v("date"), "--issued", today);
        const dueDate = date(v("due"), "--due", addDays(issuedDate, 30));
        if (dueDate < issuedDate)
          throw new UsageError(`--due ${dueDate} is before issue date ${issuedDate}`);
        const explicit = v("number");
        const clash = explicit
          ? existing.find((w) => w.op === "upsert_invoice" && w.number === explicit)
          : undefined;
        const same = existing.find(
          (w) =>
            w.op === "upsert_invoice" &&
            (explicit ? w.number === explicit : true) &&
            w.clientName === client &&
            w.amountCents === amountCents &&
            w.issuedDate === issuedDate &&
            w.dueDate === dueDate,
        );
        const number =
          explicit ??
          (same && same.op === "upsert_invoice"
            ? same.number
            : nextInvoiceNumber(existing, issuedDate));
        if (clash && !same) {
          throw new UsageError(
            `invoice ${number} already exists with different details. Pick another --number or omit it`,
          );
        }
        write = {
          op: "upsert_invoice",
          number,
          clientName: client,
          amountCents,
          issuedDate,
          dueDate,
          paymentMethod: v("method") ?? "check",
          notes: v("notes") ?? null,
        };
        label = opSummary(write);
      } else if (key === "invoice pay") {
        noExtra(1);
        const number = rest[0] ?? v("number");
        if (!number)
          throw new UsageError(
            "missing <number>. Example: fiscode-write invoice pay INV-2026-12-001",
          );
        write = {
          op: "mark_invoice_paid",
          number,
          paidDate: date(v("on") ?? v("date"), "--on", today),
          paymentMethod: v("method") ?? "check",
        };
        label = opSummary(write);
        if (!existing.some((w) => w.op === "upsert_invoice" && w.number === number)) {
          io.err(
            `warning: ${number} is not in this inbox; it will apply only if the app already has it`,
          );
        }
      } else if (key === "income add") {
        noExtra(1);
        write = {
          op: "upsert_income",
          date: date(v("on") ?? v("date"), "--on", today),
          amountCents: cents(rest[0] ?? v("amount"), "amount"),
          clientName: v("client"),
          description: v("description") ?? null,
        };
        label = opSummary(write);
      } else if (key === "expense add") {
        noExtra(1);
        const category = v("category");
        if (!category)
          throw new UsageError(
            "missing --category. Example: fiscode-write expense add 899.99 --category equipment",
          );
        const placed = v("placed-in-service");
        if (placed) date(placed, "--placed-in-service", placed);
        write = {
          op: "upsert_expense",
          date: date(v("on") ?? v("date"), "--on", today),
          amountCents: cents(rest[0] ?? v("amount"), "amount"),
          category,
          description: v("description") ?? null,
          flagForSection179: p.bools.has("section-179"),
          placedInServiceDate: placed ?? null,
        };
        label = opSummary(write);
      } else {
        throw new UsageError(`unknown command "${key}"`);
      }
      envelope = parseEnvelope({
        v: 1,
        id: v("write-id") ?? deterministicWriteId([write]),
        writes: [write],
      });
    }

    const machine = p.bools.has("json") || !io.isTTY;
    if (p.bools.has("dry-run")) {
      if (machine) json({ ok: true, dryRun: true, id: envelope.id, writes: envelope.writes });
      else io.out(`would queue: ${label} (${envelope.id})`);
      return 0;
    }
    if (!machine && !p.bools.has("yes")) {
      if (!(await io.confirm(`Queue ${label}? [y/N] `))) {
        io.out("cancelled");
        return 1;
      }
    }
    const api = v("api") ?? io.env.FISCODE_WRITE_API;
    if (api) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (io.env.FISCODE_WRITE_TOKEN)
        headers.authorization = `Bearer ${io.env.FISCODE_WRITE_TOKEN}`;
      let res: Response;
      try {
        res = await io.fetch(new URL("/local-api/writes", api), {
          method: "POST",
          headers,
          body: JSON.stringify(envelope),
        });
      } catch (err) {
        throw new RuntimeError(
          `cannot reach ${api} (${err instanceof Error ? err.message : String(err)}). Is \`fiscode-write serve\` running?`,
        );
      }
      if (res.status === 401)
        throw new RuntimeError(`${api} refused the token. Set FISCODE_WRITE_TOKEN`);
      if (res.status === 400)
        throw new UsageError(`the API rejected the write: ${await res.text()}`);
      if (!res.ok) throw new RuntimeError(`the API answered ${res.status}`);
    } else {
      try {
        enqueueWrite(inbox, envelope);
      } catch (err) {
        throw new RuntimeError(
          `cannot write to inbox ${inbox}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (machine) json({ ok: true, id: envelope.id });
    else
      io.out(
        `queued ${truncate(label, Math.max(20, (io.columns || 80) - envelope.id.length - 10))} (${envelope.id})`,
      );
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code = err instanceof UsageError ? 2 : 1;
    if (wantsJson) io.err(JSON.stringify({ ok: false, error: message, code }));
    else {
      const red = wantColor(io.isTTY, io.env);
      io.err(`${paint(red, "red", "error:")} ${message}`);
      if (err instanceof UsageError) io.err("run `fiscode-write --help` for usage");
    }
    return code;
  }
};

const subHelp = (cmd: string) =>
  `fiscode-write ${cmd} <${SUBS[cmd]!.join("|")}>\n\n${SUBS[cmd]!.map((s) => `  ${cmd} ${s}`).join("\n")}\n\nTry: fiscode-write ${cmd} ${SUBS[cmd]![0]} --help`;

const parseEnvelope = (raw: unknown): WriteEnvelope => {
  try {
    return parseWriteEnvelope(raw);
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
};

export { newWriteId, type Parsed };
