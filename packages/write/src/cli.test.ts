import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, type Io } from "./cli.ts";
import { renderTable, truncate, wantColor } from "./format.ts";
import { parseArgs } from "./args.ts";
import { markInboxApplied } from "./inbox.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fiscode-cli-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const exec = async (argv: string[], over: Partial<Io> = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    isTTY: false,
    columns: 80,
    env: {},
    now: () => new Date(2026, 11, 28),
    readStdin: async () => "",
    confirm: async () => true,
    fetch,
    ...over,
  };
  const code = await run([...argv, "-i", dir], io);
  return { code, out: out.join("\n"), err: err.join("\n") };
};

describe("table formatting", () => {
  it("right-aligns money and truncates shrinkable columns to the width", () => {
    const rows = [
      { n: "A", c: "Oak & Pine Company Incorporated", a: "$1,250.00" },
      { n: "B", c: "Z", a: "$5.00" },
    ];
    const text = renderTable(
      [
        { header: "N", get: (r) => r.n },
        { header: "CLIENT", shrink: true, get: (r) => r.c },
        { header: "AMOUNT", align: "right", get: (r) => r.a },
      ],
      rows,
      { columns: 30, color: false },
    );
    const lines = text.split("\n");
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(30);
    expect(lines[1]).toContain("…");
    expect(lines[1]!.endsWith("$1,250.00")).toBe(true);
    expect(lines[2]!.endsWith("    $5.00")).toBe(true);
  });
  it("truncates with an ellipsis", () => expect(truncate("abcdef", 4)).toBe("abc…"));
  it("honors NO_COLOR and FORCE_COLOR", () => {
    expect(wantColor(true, {})).toBe(true);
    expect(wantColor(false, {})).toBe(false);
    expect(wantColor(true, { NO_COLOR: "1" })).toBe(false);
    expect(wantColor(false, { FORCE_COLOR: "1" })).toBe(true);
    expect(wantColor(false, { FORCE_COLOR: "1", NO_COLOR: "1" })).toBe(false);
  });
});

describe("argument parsing", () => {
  it("reads short flags, =, and negative-looking positionals", () => {
    const p = parseArgs(["x", "-c", "Acme", "--due=2027-01-01", "-jy"], {
      value: { client: "c", due: "" },
      bool: { json: "j", yes: "y" },
    });
    expect(p.positionals).toEqual(["x"]);
    expect(p.values.get("client")).toBe("Acme");
    expect(p.values.get("due")).toBe("2027-01-01");
    expect(p.bools.has("json") && p.bools.has("yes")).toBe(true);
  });
});

describe("writes", () => {
  it("queues an invoice, prints compact JSON when piped, and is idempotent", async () => {
    const a = await exec(["invoice", "add", "Stott Plumbing", "300", "--due", "2027-01-20"]);
    expect(a.code).toBe(0);
    const id = JSON.parse(a.out).id as string;
    expect(id).toMatch(/^write_[0-9a-f]{16}$/);
    const b = await exec(["invoice", "add", "Stott Plumbing", "300", "--due", "2027-01-20"]);
    expect(JSON.parse(b.out).id).toBe(id);
    expect(readdirSync(join(dir, "inbox")).filter((f) => f.endsWith(".json"))).toHaveLength(1);
    const list = await exec(["invoice", "list", "--json"]);
    expect(JSON.parse(list.out)).toHaveLength(1);
    expect(JSON.parse(list.out)[0].number).toBe("INV-2026-12-001");
  });

  it("never reuses an existing invoice number by default", async () => {
    await exec(["invoice", "add", "A", "100", "--due", "2027-01-01"]);
    await exec(["invoice", "add", "B", "200", "--due", "2027-01-01"]);
    const list = JSON.parse((await exec(["invoice", "list", "--json"])).out);
    expect(list.map((r: { number: string }) => r.number).sort()).toEqual([
      "INV-2026-12-001",
      "INV-2026-12-002",
    ]);
  });

  it("refuses an explicit number that exists with different details (exit 2)", async () => {
    await exec(["invoice", "add", "A", "100", "-n", "INV-1", "--due", "2027-01-01"]);
    const r = await exec(["invoice", "add", "B", "999", "-n", "INV-1", "--due", "2027-01-01"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("already exists");
  });

  it("--dry-run writes nothing", async () => {
    const r = await exec(["client", "add", "Acme", "--dry-run"], { isTTY: true });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^would queue: client Acme/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("prompts on a TTY and respects a no; -y skips", async () => {
    const no = await exec(["client", "add", "Acme"], { isTTY: true, confirm: async () => false });
    expect(no.code).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
    const yes = await exec(["client", "add", "Acme", "-y"], {
      isTTY: true,
      confirm: async () => {
        throw new Error("should not prompt");
      },
    });
    expect(yes.code).toBe(0);
    expect(yes.out).toMatch(/^queued client Acme \(write_/);
  });

  it("exit codes: 2 for usage/validation, JSON error with --json", async () => {
    expect((await exec(["nope"])).code).toBe(2);
    expect((await exec(["invoice", "add", "A", "abc"])).code).toBe(2);
    expect((await exec(["expense", "add", "5"])).code).toBe(2);
    const j = await exec(["invoice", "pay", "X", "--on", "2026-13-40", "--json"]);
    expect(j.code).toBe(2);
    expect(JSON.parse(j.err)).toMatchObject({ ok: false, code: 2 });
  });

  it("reads an envelope from stdin", async () => {
    const env = { v: 1, id: "write_x", writes: [{ op: "upsert_client", name: "Acme" }] };
    const r = await exec(["apply", "-"], { readStdin: async () => JSON.stringify(env) });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ ok: true, id: "write_x" });
  });

  it("has help with an example for every subcommand", async () => {
    for (const k of [
      ["invoice", "add"],
      ["invoice", "pay"],
      ["client", "add"],
      ["expense", "add"],
    ]) {
      const r = await exec([...k, "--help"]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("example:");
    }
    expect((await exec(["invoice", "--help"])).out).toContain("invoice list");
  });
});

describe("lists", () => {
  const seed = async () => {
    await exec([
      "invoice",
      "add",
      "Harbor Dental",
      "1250",
      "--issued",
      "2026-11-03",
      "--due",
      "2026-12-03",
    ]);
    await exec([
      "invoice",
      "add",
      "Stott Plumbing",
      "300",
      "--issued",
      "2026-12-21",
      "--due",
      "2027-01-20",
    ]);
  };

  it("invoice list table: overdue hint, total, outstanding, no color without TTY", async () => {
    await seed();
    const r = await exec(["invoice", "list"], { isTTY: true, env: { NO_COLOR: "1" } });
    expect(r.out).toContain("overdue 25d");
    expect(r.out).toContain("$1,250.00");
    expect(r.out).toContain("TOTAL");
    expect(r.out).toContain("$1,550.00");
    expect(r.out).not.toContain("\x1b[");
  });

  it("colors status on a TTY", async () => {
    await seed();
    const r = await exec(["invoice", "list"], { isTTY: true });
    expect(r.out).toContain("\x1b[31m");
  });

  it("piped list is TSV with raw cents and no decoration", async () => {
    await seed();
    const r = await exec(["invoice", "list"]);
    const rows = r.out.split("\n").map((l) => l.split("\t"));
    expect(rows).toHaveLength(2);
    expect(rows.find((c) => c[0] === "INV-2026-12-001")).toEqual([
      "INV-2026-12-001",
      "Stott Plumbing",
      "2026-12-21",
      "2027-01-20",
      "unpaid",
      "30000",
    ]);
  });

  it("empty state suggests a next step", async () => {
    const r = await exec(["invoice", "list"], { isTTY: true });
    expect(r.out).toMatch(/^No invoices yet\. Add one: fiscode-write invoice add/);
  });

  it("list shows pending vs applied", async () => {
    await exec(["client", "add", "Acme"]);
    const id = JSON.parse((await exec(["client", "add", "Acme"])).out).id as string;
    markInboxApplied(dir, id);
    await exec(["client", "add", "Beta"]);
    const r = await exec(["list"]);
    const statuses = r.out.split("\n").map((l) => l.split("\t")[3]);
    expect(statuses.sort()).toEqual(["applied", "pending"]);
  });

  it("paid invoices are marked paid", async () => {
    await seed();
    await exec(["invoice", "pay", "INV-2026-12-001", "--on", "2026-12-28"]);
    const rows = JSON.parse((await exec(["invoice", "list", "--json"])).out);
    expect(rows.find((x: { number: string }) => x.number === "INV-2026-12-001").status).toBe(
      "paid",
    );
  });
});

describe("--api transport (better-fetch)", () => {
  const api = (status: number, body: unknown, seen?: Request[]) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen?.push(new Request(input, init));
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
  const post = (f: typeof fetch, env: Record<string, string> = {}) =>
    exec(["client", "add", "Acme", "--api", "http://127.0.0.1:3011"], { fetch: f, env });

  it("posts with the bearer token and reports the id", async () => {
    const seen: Request[] = [];
    const r = await post(api(201, { ok: true, id: "write_1" }, seen), {
      FISCODE_WRITE_TOKEN: "t0k",
    });
    expect(r.code).toBe(0);
    expect(seen[0]!.url).toBe("http://127.0.0.1:3011/local-api/writes");
    expect(seen[0]!.headers.get("authorization")).toBe("Bearer t0k");
  });
  it("maps 401, 400, 500 and network failure to actionable errors", async () => {
    const e401 = await post(api(401, { error: "unauthorized" }));
    expect([e401.code, e401.err]).toEqual([1, expect.stringContaining("FISCODE_WRITE_TOKEN")]);
    const e400 = await post(api(400, { error: "bad op" }));
    expect([e400.code, e400.err]).toEqual([2, expect.stringContaining("bad op")]);
    const e500 = await post(api(500, { error: "boom" }));
    expect([e500.code, e500.err]).toEqual([1, expect.stringContaining("500")]);
    const down = await post((async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as typeof fetch);
    expect([down.code, down.err]).toEqual([1, expect.stringContaining("serve")]);
  });
  it("does not retry a failed write", async () => {
    const seen: Request[] = [];
    await post(api(500, { error: "x" }, seen));
    expect(seen).toHaveLength(1);
  });
});
