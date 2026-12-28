import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { setupTestDb, teardownTestDb } from "../test/setup-db.ts";
import { buildBundle, clientRepo, incomeRepo, invoiceRepo } from "./index.ts";
import { invoiceDisplayStatus, isInvoiceOverdue, outstandingCents } from "./invoices.ts";
import { profileRepo } from "./profile.ts";

let sqlite: Database.Database;
beforeEach(() => {
  sqlite = setupTestDb();
});
afterEach(() => {
  teardownTestDb(sqlite);
});

const seedProfile = () =>
  profileRepo.upsert({
    filingStatus: "single",
    state: "UT",
    seStartDate: "2026-01-01",
    dependents: 0,
    tracksRoth: false,
    usesRetirement: false,
    quarterlyMethod: "annualized",
    prepLeadDays: 14,
    priorYearTotalTaxCents: null,
    priorYearAgiCents: null,
    priorYearStateTaxCents: null,
    priorYearFiguresYear: null,
    priorYearNotFiled: null,
  });

describe("invoice schema and CRUD", () => {
  it("creates, lists, updates and soft-deletes an invoice", async () => {
    const client = await clientRepo.create({
      name: "Stott Plumbing",
      type: "recurring",
      notes: null,
      defaultRateCents: null,
      defaultCommissionRate: null,
      deletedAt: null,
    });
    const created = await invoiceRepo.create({
      number: "INV-2026-12-001",
      clientId: client.id,
      amountCents: 300_00,
      issuedDate: "2026-12-21",
      dueDate: "2027-01-20",
      paymentMethod: "check",
      notes: "Net 30",
      status: "unpaid",
      paidDate: null,
      incomeId: null,
      deletedAt: null,
    });
    expect(created.number).toBe("INV-2026-12-001");
    expect((await invoiceRepo.list()).map((r) => r.id)).toEqual([created.id]);

    const updated = await invoiceRepo.update(created.id, { notes: "Net 30, check" });
    expect(updated?.notes).toBe("Net 30, check");

    await invoiceRepo.softDelete(created.id);
    expect(await invoiceRepo.list()).toEqual([]);
    expect((await invoiceRepo.listIncludingDeleted())[0]?.deletedAt).toBeTruthy();
  });

  it("refuses a second live invoice with the same number", async () => {
    const client = await clientRepo.create({
      name: "Stott Plumbing",
      type: null,
      notes: null,
      defaultRateCents: null,
      defaultCommissionRate: null,
      deletedAt: null,
    });
    const row = {
      number: "INV-2026-12-001",
      clientId: client.id,
      amountCents: 300_00,
      issuedDate: "2026-12-21",
      dueDate: "2027-01-20",
      paymentMethod: "check",
      notes: null,
      status: "unpaid",
      paidDate: null,
      incomeId: null,
      deletedAt: null,
    };
    await invoiceRepo.create(row);
    await expect(invoiceRepo.create(row)).rejects.toThrow(/already used/);
  });
});

describe("overdue and outstanding", () => {
  it("marks unpaid invoices overdue after the due date", () => {
    const row = { status: "unpaid", dueDate: "2027-01-20", deletedAt: null };
    expect(isInvoiceOverdue(row, "2027-01-20")).toBe(false);
    expect(isInvoiceOverdue(row, "2027-01-21")).toBe(true);
    expect(invoiceDisplayStatus(row, "2027-01-21")).toBe("overdue");
    expect(invoiceDisplayStatus({ ...row, status: "paid" }, "2027-01-21")).toBe("paid");
  });

  it("totals only unpaid live invoices", () => {
    expect(
      outstandingCents([
        { status: "unpaid", amountCents: 300_00, deletedAt: null },
        { status: "paid", amountCents: 300_00, deletedAt: null },
        { status: "void", amountCents: 100_00, deletedAt: null },
        { status: "unpaid", amountCents: 50_00, deletedAt: "2026-12-22T00:00:00.000Z" },
      ]),
    ).toBe(300_00);
  });
});

describe("mark paid → income, cash basis", () => {
  it("does not count an unpaid invoice as taxable income", async () => {
    await seedProfile();
    const client = await clientRepo.create({
      name: "Stott Plumbing",
      type: null,
      notes: null,
      defaultRateCents: null,
      defaultCommissionRate: null,
      deletedAt: null,
    });
    await invoiceRepo.create({
      number: "INV-2026-12-001",
      clientId: client.id,
      amountCents: 300_00,
      issuedDate: "2026-12-21",
      dueDate: "2027-01-20",
      paymentMethod: "check",
      notes: null,
      status: "unpaid",
      paidDate: null,
      incomeId: null,
      deletedAt: null,
    });
    const bundle = await buildBundle();
    expect(bundle.income).toEqual([]);
    expect(bundle.invoices).toHaveLength(1);
    expect(bundle.invoices[0]?.status).toBe("unpaid");
  });

  it("creates one income row on the received date and does not double-count a second mark-paid", async () => {
    await seedProfile();
    const client = await clientRepo.create({
      name: "Stott Plumbing",
      type: null,
      notes: null,
      defaultRateCents: null,
      defaultCommissionRate: null,
      deletedAt: null,
    });
    const inv = await invoiceRepo.create({
      number: "INV-2026-12-001",
      clientId: client.id,
      amountCents: 300_00,
      issuedDate: "2026-12-21",
      dueDate: "2027-01-20",
      paymentMethod: "check",
      notes: null,
      status: "unpaid",
      paidDate: null,
      incomeId: null,
      deletedAt: null,
    });

    const first = await invoiceRepo.markPaid(inv.id, {
      paidDate: "2027-01-15",
      paymentMethod: "check",
    });
    expect(first.createdIncome).toBe(true);
    expect(first.invoice.status).toBe("paid");
    expect(first.invoice.paidDate).toBe("2027-01-15");
    expect(first.income.date).toBe("2027-01-15");
    expect(first.income.amountCents).toBe(300_00);
    expect(first.income.clientId).toBe(client.id);
    expect(await incomeRepo.list()).toHaveLength(1);

    const second = await invoiceRepo.markPaid(inv.id, { paidDate: "2027-01-16" });
    expect(second.createdIncome).toBe(false);
    expect(second.income.id).toBe(first.income.id);
    expect(await incomeRepo.list()).toHaveLength(1);

    const bundle = await buildBundle();
    expect(bundle.income).toHaveLength(1);
    expect(bundle.income[0]?.date).toBe("2027-01-15");
    expect(bundle.invoices[0]?.incomeId).toBe(bundle.income[0]?.id);
  });
});
