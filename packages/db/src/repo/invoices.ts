import { and, eq, isNull } from "drizzle-orm";
import { newId } from "@fiscode/core";

import { getDb, runAtomic } from "../client.ts";
import {
  history as historyTable,
  income,
  invoice,
  type IncomeRow,
  type InvoiceInsert,
  type InvoiceRow,
} from "../schema/index.ts";
import { newRowTimestamps, touchTimestamps } from "./base.ts";
import { makeCrudRepo } from "./crud.ts";

export const INVOICE_STATUSES = ["unpaid", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export class InvoiceError extends Error {
  override readonly name: string = "InvoiceError";
}

const crud = makeCrudRepo<InvoiceInsert, InvoiceRow>(invoice, "invoice", {
  orderBy: "issuedDate",
});

const liveByNumber = async (number: string): Promise<InvoiceRow | undefined> => {
  const db = getDb();
  const rows = (await db
    .select()
    .from(invoice)
    .where(and(eq(invoice.number, number), isNull(invoice.deletedAt)))
    .limit(1)) as InvoiceRow[];
  return rows[0];
};

const assertNumberFree = async (number: string, exceptId?: string): Promise<void> => {
  const existing = await liveByNumber(number);
  if (existing && existing.id !== exceptId) {
    throw new InvoiceError(`Invoice number ${number} is already used.`);
  }
};

export type MarkPaidInput = {
  paidDate: string;
  paymentMethod?: string | null;
  /** Link this income row instead of creating one. Must already exist. */
  incomeId?: string;
};

export type MarkPaidResult = {
  invoice: InvoiceRow;
  income: IncomeRow;
  createdIncome: boolean;
};

/**
 * Invoices, plus the cash-basis mark-paid path: paying one writes a matching
 * income row dated the received day, and a second mark-paid is a no-op.
 */
export const invoiceRepo = {
  ...crud,

  async create(input: Omit<InvoiceInsert, "id" | "createdAt" | "updatedAt">): Promise<InvoiceRow> {
    await assertNumberFree(input.number);
    return crud.create(input);
  },

  async update(
    id: string,
    patch: Parameters<typeof crud.update>[1],
  ): Promise<InvoiceRow | undefined> {
    if (typeof patch.number === "string") await assertNumberFree(patch.number, id);
    return crud.update(id, patch);
  },

  async getByNumber(number: string): Promise<InvoiceRow | undefined> {
    return liveByNumber(number);
  },

  /**
   * Record that the money arrived. Creates one income row (or links `incomeId`)
   * and sets status to paid. Calling it again on a paid invoice returns the
   * same pair and writes nothing, so tax totals cannot double-count.
   */
  async markPaid(id: string, input: MarkPaidInput): Promise<MarkPaidResult> {
    const current = await crud.get(id);
    if (!current) throw new InvoiceError("That invoice is not here.");
    if (current.status === "void") {
      throw new InvoiceError("A void invoice cannot be marked paid.");
    }

    const db = getDb();
    if (current.status === "paid" && current.incomeId) {
      const [existing] = (await db
        .select()
        .from(income)
        .where(eq(income.id, current.incomeId))
        .limit(1)) as IncomeRow[];
      if (existing && !existing.deletedAt) {
        return { invoice: current, income: existing, createdIncome: false };
      }
    }

    let incomeRow: IncomeRow | undefined;
    let createdIncome = false;
    if (input.incomeId) {
      const [linked] = (await db
        .select()
        .from(income)
        .where(and(eq(income.id, input.incomeId), isNull(income.deletedAt)))
        .limit(1)) as IncomeRow[];
      if (!linked) throw new InvoiceError("That income row is not here.");
      incomeRow = linked;
    } else if (current.incomeId) {
      const [linked] = (await db
        .select()
        .from(income)
        .where(and(eq(income.id, current.incomeId), isNull(income.deletedAt)))
        .limit(1)) as IncomeRow[];
      incomeRow = linked;
    }

    const stamps = newRowTimestamps();
    const queries = [];
    if (!incomeRow) {
      const incomeId = newId();
      const row = {
        id: incomeId,
        date: input.paidDate,
        clientId: current.clientId,
        amountCents: current.amountCents,
        sourceType: "1099",
        kind: "recurring",
        description: current.number,
        notes: input.paymentMethod ?? current.paymentMethod,
        deletedAt: null,
        ...stamps,
      };
      queries.push(db.insert(income).values(row));
      queries.push(
        db.insert(historyTable).values({
          id: newId(),
          entity: "income",
          entityId: incomeId,
          op: "insert",
          beforeJson: null,
          afterJson: JSON.stringify(row),
          at: stamps.createdAt,
        }),
      );
      createdIncome = true;
      incomeRow = row as IncomeRow;
    }

    const afterInvoice = {
      ...current,
      status: "paid",
      paidDate: input.paidDate,
      incomeId: incomeRow.id,
      paymentMethod:
        input.paymentMethod === undefined ? current.paymentMethod : input.paymentMethod,
      ...touchTimestamps(),
    };
    queries.push(
      db
        .update(invoice)
        .set({
          status: "paid",
          paidDate: input.paidDate,
          incomeId: incomeRow.id,
          paymentMethod: afterInvoice.paymentMethod,
          ...touchTimestamps(),
        })
        .where(eq(invoice.id, id)),
    );
    queries.push(
      db.insert(historyTable).values({
        id: newId(),
        entity: "invoice",
        entityId: id,
        op: "update",
        beforeJson: JSON.stringify(current),
        afterJson: JSON.stringify(afterInvoice),
        at: new Date().toISOString(),
      }),
    );
    await runAtomic(queries);

    const paid = (await crud.get(id))!;
    const [savedIncome] = (await db
      .select()
      .from(income)
      .where(eq(income.id, incomeRow.id))
      .limit(1)) as IncomeRow[];
    return { invoice: paid, income: savedIncome!, createdIncome };
  },
};

/** Unpaid and past due, by calendar date. Paid and void are never overdue. */
export const isInvoiceOverdue = (
  row: Pick<InvoiceRow, "status" | "dueDate" | "deletedAt">,
  today: string,
): boolean => row.deletedAt === null && row.status === "unpaid" && row.dueDate < today;

export const invoiceDisplayStatus = (
  row: Pick<InvoiceRow, "status" | "dueDate" | "deletedAt">,
  today: string,
): "unpaid" | "paid" | "void" | "overdue" => {
  if (row.status === "paid" || row.status === "void") return row.status;
  return isInvoiceOverdue(row, today) ? "overdue" : "unpaid";
};

export const outstandingCents = (
  rows: ReadonlyArray<Pick<InvoiceRow, "status" | "amountCents" | "deletedAt">>,
): number =>
  rows
    .filter((r) => r.deletedAt === null && r.status === "unpaid")
    .reduce((sum, r) => sum + r.amountCents, 0);
