import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupTestDb, teardownTestDb } from "@fiscode/db/test";
import {
  applyWriteEnvelope,
  clientRepo,
  expenseRepo,
  incomeRepo,
  invoiceRepo,
  parseWriteEnvelope,
} from "@fiscode/db/repo";
import { enqueueWrite, listPending, listPendingWrites, markInboxApplied } from "./inbox.ts";
import { createWriteApp } from "./server.ts";

let sqlite: ReturnType<typeof setupTestDb>;
let dir: string;
beforeEach(() => {
  sqlite = setupTestDb();
  dir = mkdtempSync(join(tmpdir(), "fiscode-write-"));
});
afterEach(() => {
  teardownTestDb(sqlite);
  rmSync(dir, { recursive: true, force: true });
});

const auth = { authorization: "Bearer test-token", host: "127.0.0.1" };

describe("write envelope validation", () => {
  it("refuses a payload with no writes", () => {
    expect(() => parseWriteEnvelope({ v: 1, id: "w1", writes: [] })).toThrow();
  });

  it("refuses a path-like write id", () => {
    expect(() =>
      parseWriteEnvelope({
        v: 1,
        id: "../escape",
        writes: [{ op: "upsert_client", name: "Stott" }],
      }),
    ).toThrow();
  });

  it("refuses marking an invoice paid through upsert_invoice", () => {
    expect(() =>
      parseWriteEnvelope({
        v: 1,
        id: "w1",
        writes: [
          {
            op: "upsert_invoice",
            number: "INV-2026-12-001",
            clientName: "Stott Plumbing",
            amountCents: 30000,
            issuedDate: "2026-12-21",
            dueDate: "2027-01-20",
            status: "paid",
          },
        ],
      }),
    ).toThrow();
  });

  it("refuses an invoice with a bad date", () => {
    expect(() =>
      parseWriteEnvelope({
        v: 1,
        id: "w1",
        writes: [
          {
            op: "upsert_invoice",
            number: "INV-2026-12-001",
            clientName: "Stott Plumbing",
            amountCents: 30000,
            issuedDate: "12/21/2026",
            dueDate: "2027-01-20",
          },
        ],
      }),
    ).toThrow(/YYYY-MM-DD/);
  });
});

describe("applyWriteEnvelope", () => {
  it("upserts a client, invoice, payment and equipment expense, and is idempotent", async () => {
    const first = await applyWriteEnvelope({
      v: 1,
      id: "write_stott_1",
      writes: [
        { op: "upsert_client", id: "cl_stott", name: "Stott Plumbing", type: "recurring" },
        {
          op: "upsert_invoice",
          id: "inv_stott_1",
          number: "INV-2026-12-001",
          clientId: "cl_stott",
          amountCents: 300_00,
          issuedDate: "2026-12-21",
          dueDate: "2027-01-20",
          paymentMethod: "check",
        },
        {
          op: "upsert_expense",
          id: "ex_desk",
          date: "2026-01-20",
          amountCents: 899_99,
          category: "equipment",
          description: "Standing desk",
          flagForSection179: true,
          placedInServiceDate: "2026-02-01",
        },
      ],
    });
    expect(first.skipped).toBe(false);
    expect((await clientRepo.list()).map((c) => c.name)).toEqual(["Stott Plumbing"]);
    expect((await invoiceRepo.list())[0]?.number).toBe("INV-2026-12-001");
    expect((await expenseRepo.list())[0]).toMatchObject({
      category: "equipment",
      flagForSection179: true,
      placedInServiceDate: "2026-02-01",
    });
    expect(await incomeRepo.list()).toEqual([]);

    const paid = await applyWriteEnvelope({
      v: 1,
      id: "write_stott_paid",
      writes: [
        {
          op: "mark_invoice_paid",
          number: "INV-2026-12-001",
          paidDate: "2027-01-15",
          paymentMethod: "check",
        },
      ],
    });
    expect(paid.skipped).toBe(false);
    expect(await incomeRepo.list()).toHaveLength(1);
    expect((await invoiceRepo.list())[0]?.status).toBe("paid");

    const again = await applyWriteEnvelope({
      v: 1,
      id: "write_stott_paid",
      writes: [
        {
          op: "mark_invoice_paid",
          number: "INV-2026-12-001",
          paidDate: "2027-01-16",
        },
      ],
    });
    expect(again.skipped).toBe(true);
    expect(await incomeRepo.list()).toHaveLength(1);
  });

  it("does not insert a second income row when a failed envelope is retried", async () => {
    const envelope = {
      v: 1 as const,
      id: "write_retry_income",
      writes: [
        { op: "upsert_income" as const, date: "2026-12-21", amountCents: 300_00 },
        {
          op: "upsert_invoice" as const,
          number: "INV-missing",
          clientName: "Nobody",
          amountCents: 100,
          issuedDate: "2026-12-21",
          dueDate: "2027-01-20",
        },
      ],
    };
    await expect(applyWriteEnvelope(envelope)).rejects.toThrow(/No client named/);
    expect(await incomeRepo.list()).toHaveLength(1);
    await expect(applyWriteEnvelope(envelope)).rejects.toThrow(/No client named/);
    expect(await incomeRepo.list()).toHaveLength(1);
  });
});

describe("inbox and local API", () => {
  it("queues a file the API can list, then acks it", async () => {
    const body = parseWriteEnvelope({
      v: 1,
      id: "write_api_1",
      writes: [{ op: "upsert_client", name: "Stott Plumbing" }],
    });
    enqueueWrite(dir, body);
    expect(listPendingWrites(dir)).toHaveLength(1);

    const app = createWriteApp(dir, "test-token");
    const denied = await app.request("/local-api/writes/pending", {
      headers: { host: "127.0.0.1" },
    });
    expect(denied.status).toBe(401);

    const pending = await app.request("/local-api/writes/pending", { headers: auth });
    expect(pending.status).toBe(200);
    expect(((await pending.json()) as { writes: unknown[] }).writes).toHaveLength(1);

    const posted = await app.request("/local-api/writes", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({
        v: 1,
        id: "write_api_2",
        writes: [{ op: "upsert_income", date: "2026-12-21", amountCents: 100 }],
      }),
    });
    expect(posted.status).toBe(201);

    const traversal = await app.request("/local-api/writes/..%2F..%2Fx/ack", {
      method: "POST",
      headers: auth,
    });
    expect(traversal.status).toBe(400);

    const bad = await app.request("/local-api/writes", {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ v: 1, id: "bad", writes: [{ op: "nope" }] }),
    });
    expect(bad.status).toBe(400);

    markInboxApplied(dir, "write_api_1");
    expect(listPendingWrites(dir).map((w) => w.id)).toEqual(["write_api_2"]);
  });

  it("quarantines a bad inbox file and keeps the rest", () => {
    enqueueWrite(
      dir,
      parseWriteEnvelope({
        v: 1,
        id: "write_ok",
        writes: [{ op: "upsert_client", name: "Stott Plumbing" }],
      }),
    );
    writeFileSync(join(dir, "inbox", "broken.json"), "{", "utf8");
    chmodSync(join(dir, "inbox", "broken.json"), 0o600);
    const listed = listPending(dir);
    expect(listed.writes.map((w) => w.id)).toEqual(["write_ok"]);
    expect(listed.failed).toEqual(["broken.json"]);
    expect(readdirSync(join(dir, "inbox", "failed"))).toContain("broken.json");
  });
});
