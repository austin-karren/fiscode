import { and, eq, isNull } from "drizzle-orm";
import { newId } from "@fiscode/core";
import { z } from "zod";

import { getDb } from "../client.ts";
import {
  client,
  expense,
  income,
  invoice,
  meta,
  type ClientRow,
  type ExpenseRow,
  type IncomeRow,
  type InvoiceRow,
} from "../schema/index.ts";
import { newRowTimestamps, touchTimestamps, writeHistory } from "./base.ts";
import { invoiceRepo } from "./invoices.ts";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const centsAmount = z.number().int().positive();
/** File-safe write and record ids. No slashes, dots, or spaces. */
export const WRITE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const writeId = z.string().regex(WRITE_ID_RE, "Use a write id of letters, digits, _ or -");

export const writeOpSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("upsert_client"),
    id: z.string().min(1).optional(),
    name: z.string().min(1),
    type: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    defaultRateCents: z.number().int().nullable().optional(),
    defaultCommissionRate: z.number().int().nullable().optional(),
  }),
  z.object({
    op: z.literal("upsert_invoice"),
    id: z.string().min(1).optional(),
    number: z.string().min(1),
    clientId: z.string().min(1).optional(),
    clientName: z.string().min(1).optional(),
    amountCents: centsAmount,
    issuedDate: isoDate,
    dueDate: isoDate,
    paymentMethod: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    // paid is refused: payment goes through mark_invoice_paid, which creates income.
    status: z.enum(["unpaid", "void"]).optional(),
  }),
  z.object({
    op: z.literal("mark_invoice_paid"),
    id: z.string().min(1).optional(),
    number: z.string().min(1).optional(),
    paidDate: isoDate,
    paymentMethod: z.string().nullable().optional(),
    incomeId: z.string().min(1).optional(),
  }),
  z.object({
    op: z.literal("upsert_income"),
    id: z.string().min(1).optional(),
    date: isoDate,
    amountCents: centsAmount,
    clientId: z.string().nullable().optional(),
    clientName: z.string().min(1).optional(),
    sourceType: z.enum(["1099", "w2"]).optional(),
    kind: z.enum(["recurring", "bonus", "consulting", "other"]).optional(),
    description: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
  }),
  z.object({
    op: z.literal("upsert_expense"),
    id: z.string().min(1).optional(),
    date: isoDate,
    amountCents: centsAmount,
    category: z.string().min(1),
    clientId: z.string().nullable().optional(),
    clientName: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    reason: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    flagForSection179: z.boolean().optional(),
    startupExpense: z.boolean().optional(),
    placedInServiceDate: isoDate.nullable().optional(),
  }),
]);

export const writeEnvelopeSchema = z.object({
  v: z.literal(1),
  id: writeId,
  writes: z.array(writeOpSchema).min(1),
});

export type WriteOp = z.infer<typeof writeOpSchema>;
export type WriteEnvelope = z.infer<typeof writeEnvelopeSchema>;

export class WriteError extends Error {
  override readonly name: string = "WriteError";
}

const appliedKey = (id: string) => `write:${id}`;

export const parseWriteEnvelope = (raw: unknown): WriteEnvelope => {
  const parsed = writeEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new WriteError(parsed.error.issues.map((i) => i.message).join("; "));
  }
  return parsed.data;
};

const liveClientByName = async (name: string): Promise<ClientRow | undefined> => {
  const db = getDb();
  const rows = (await db
    .select()
    .from(client)
    .where(and(eq(client.name, name), isNull(client.deletedAt)))
    .limit(1)) as ClientRow[];
  return rows[0];
};

const resolveClientId = async (
  clientId: string | null | undefined,
  clientName: string | undefined,
): Promise<string | null> => {
  if (clientId) return clientId;
  if (!clientName) return null;
  const found = await liveClientByName(clientName);
  if (!found) throw new WriteError(`No client named "${clientName}".`);
  return found.id;
};

const insertWithId = async <T extends { id: string }>(
  table: unknown,
  entity: string,
  row: T,
): Promise<T> => {
  const db = getDb();
  await db.insert(table as never).values(row as never);
  await writeHistory(entity, row.id, "insert", undefined, row);
  return row;
};

const upsertClient = async (op: Extract<WriteOp, { op: "upsert_client" }>): Promise<ClientRow> => {
  const db = getDb();
  if (op.id) {
    const [existing] = (await db
      .select()
      .from(client)
      .where(eq(client.id, op.id))
      .limit(1)) as ClientRow[];
    if (existing) {
      await db
        .update(client)
        .set({
          name: op.name,
          type: op.type ?? existing.type,
          notes: op.notes === undefined ? existing.notes : op.notes,
          defaultRateCents:
            op.defaultRateCents === undefined ? existing.defaultRateCents : op.defaultRateCents,
          defaultCommissionRate:
            op.defaultCommissionRate === undefined
              ? existing.defaultCommissionRate
              : op.defaultCommissionRate,
          deletedAt: null,
          ...touchTimestamps(),
        })
        .where(eq(client.id, op.id));
      const [after] = (await db
        .select()
        .from(client)
        .where(eq(client.id, op.id))
        .limit(1)) as ClientRow[];
      await writeHistory("client", op.id, "update", existing, after);
      return after!;
    }
    const byName = await liveClientByName(op.name);
    if (byName) return upsertClient({ ...op, id: byName.id });
    return insertWithId(client, "client", {
      id: op.id,
      name: op.name,
      type: op.type ?? null,
      notes: op.notes ?? null,
      defaultRateCents: op.defaultRateCents ?? null,
      defaultCommissionRate: op.defaultCommissionRate ?? null,
      deletedAt: null,
      ...newRowTimestamps(),
    });
  }
  const byName = await liveClientByName(op.name);
  if (byName) {
    return upsertClient({ ...op, id: byName.id });
  }
  return insertWithId(client, "client", {
    id: newId(),
    name: op.name,
    type: op.type ?? null,
    notes: op.notes ?? null,
    defaultRateCents: op.defaultRateCents ?? null,
    defaultCommissionRate: op.defaultCommissionRate ?? null,
    deletedAt: null,
    ...newRowTimestamps(),
  });
};

const upsertInvoice = async (
  op: Extract<WriteOp, { op: "upsert_invoice" }>,
): Promise<InvoiceRow> => {
  const clientId = await resolveClientId(op.clientId, op.clientName);
  if (!clientId) throw new WriteError("An invoice needs clientId or clientName.");
  const existing = op.id
    ? ((await invoiceRepo.get(op.id)) ?? (await invoiceRepo.getByNumber(op.number)))
    : await invoiceRepo.getByNumber(op.number);
  const fields = {
    number: op.number,
    clientId,
    amountCents: op.amountCents,
    issuedDate: op.issuedDate,
    dueDate: op.dueDate,
    paymentMethod: op.paymentMethod ?? null,
    notes: op.notes ?? null,
    status: op.status ?? existing?.status ?? "unpaid",
    paidDate: existing?.paidDate ?? null,
    incomeId: existing?.incomeId ?? null,
    deletedAt: null,
  };
  if (existing) {
    if (!op.id || existing.id !== op.id) {
      throw new WriteError(
        `Invoice ${op.number} already exists. Pass its id to update it, or use a new number.`,
      );
    }
    return (await invoiceRepo.update(existing.id, fields))!;
  }
  if (op.id) {
    return insertWithId(invoice, "invoice", { id: op.id, ...fields, ...newRowTimestamps() });
  }
  return invoiceRepo.create(fields);
};

const markPaid = async (op: Extract<WriteOp, { op: "mark_invoice_paid" }>) => {
  const current = op.id
    ? await invoiceRepo.get(op.id)
    : op.number
      ? await invoiceRepo.getByNumber(op.number)
      : undefined;
  if (!current) throw new WriteError("That invoice is not here.");
  return invoiceRepo.markPaid(current.id, {
    paidDate: op.paidDate,
    paymentMethod: op.paymentMethod,
    incomeId: op.incomeId,
  });
};

const upsertIncome = async (op: Extract<WriteOp, { op: "upsert_income" }>): Promise<IncomeRow> => {
  const db = getDb();
  const clientId = await resolveClientId(op.clientId, op.clientName);
  const fields = {
    date: op.date,
    clientId,
    amountCents: op.amountCents,
    sourceType: op.sourceType ?? "1099",
    kind: op.kind ?? "recurring",
    description: op.description ?? null,
    notes: op.notes ?? null,
    deletedAt: null,
  };
  if (op.id) {
    const [existing] = (await db
      .select()
      .from(income)
      .where(eq(income.id, op.id))
      .limit(1)) as IncomeRow[];
    if (existing) {
      await db
        .update(income)
        .set({ ...fields, ...touchTimestamps() })
        .where(eq(income.id, op.id));
      const [after] = (await db
        .select()
        .from(income)
        .where(eq(income.id, op.id))
        .limit(1)) as IncomeRow[];
      await writeHistory("income", op.id, "update", existing, after);
      return after!;
    }
    return insertWithId(income, "income", { id: op.id, ...fields, ...newRowTimestamps() });
  }
  throw new WriteError("upsert_income needs an id so a retry cannot insert a second row.");
};

const upsertExpense = async (
  op: Extract<WriteOp, { op: "upsert_expense" }>,
): Promise<ExpenseRow> => {
  const db = getDb();
  const clientId = await resolveClientId(op.clientId, op.clientName);
  const fields = {
    date: op.date,
    amountCents: op.amountCents,
    category: op.category,
    clientId,
    description: op.description ?? null,
    reason: op.reason ?? null,
    notes: op.notes ?? null,
    flagForSection179: op.flagForSection179 ?? false,
    startupExpense: op.startupExpense ?? false,
    placedInServiceDate: op.placedInServiceDate ?? null,
    deletedAt: null,
  };
  if (op.id) {
    const [existing] = (await db
      .select()
      .from(expense)
      .where(eq(expense.id, op.id))
      .limit(1)) as ExpenseRow[];
    if (existing) {
      await db
        .update(expense)
        .set({ ...fields, ...touchTimestamps() })
        .where(eq(expense.id, op.id));
      const [after] = (await db
        .select()
        .from(expense)
        .where(eq(expense.id, op.id))
        .limit(1)) as ExpenseRow[];
      await writeHistory("expense", op.id, "update", existing, after);
      return after!;
    }
    return insertWithId(expense, "expense", { id: op.id, ...fields, ...newRowTimestamps() });
  }
  throw new WriteError("upsert_expense needs an id so a retry cannot insert a second row.");
};

export type ApplyWriteResult = {
  id: string;
  skipped: boolean;
  results: unknown[];
};

const derivedId = (envelopeId: string, index: number, prefix: string): string =>
  `${prefix}_${envelopeId}_${index}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128);

/** Fill missing record ids from the envelope id and op index, so a retry updates the same rows. */
export const withDerivedIds = (envelope: WriteEnvelope): WriteEnvelope => ({
  ...envelope,
  writes: envelope.writes.map((op, index) => {
    if (op.op === "upsert_client" && !op.id)
      return { ...op, id: derivedId(envelope.id, index, "cl") };
    if (op.op === "upsert_invoice" && !op.id)
      return { ...op, id: derivedId(envelope.id, index, "inv") };
    if (op.op === "upsert_income" && !op.id)
      return { ...op, id: derivedId(envelope.id, index, "in") };
    if (op.op === "upsert_expense" && !op.id)
      return { ...op, id: derivedId(envelope.id, index, "ex") };
    return op;
  }),
});

const claimEnvelope = async (id: string): Promise<"apply" | "skip"> => {
  const db = getDb();
  const key = appliedKey(id);
  const [row] = await db.select().from(meta).where(eq(meta.key, key)).limit(1);
  if (row?.value === "applied") return "skip";
  if (!row) {
    await db.insert(meta).values({ key, value: "pending" }).onConflictDoNothing();
    const [again] = await db.select().from(meta).where(eq(meta.key, key)).limit(1);
    if (again?.value === "applied") return "skip";
  }
  return "apply";
};

/** Apply one envelope. The same `id` a second time writes nothing once it has finished. */
export const applyWriteEnvelope = async (raw: unknown): Promise<ApplyWriteResult> => {
  const envelope = withDerivedIds(parseWriteEnvelope(raw));
  if ((await claimEnvelope(envelope.id)) === "skip") {
    return { id: envelope.id, skipped: true, results: [] };
  }
  const results: unknown[] = [];
  for (const op of envelope.writes) {
    switch (op.op) {
      case "upsert_client":
        results.push(await upsertClient(op));
        break;
      case "upsert_invoice":
        results.push(await upsertInvoice(op));
        break;
      case "mark_invoice_paid":
        results.push(await markPaid(op));
        break;
      case "upsert_income":
        results.push(await upsertIncome(op));
        break;
      case "upsert_expense":
        results.push(await upsertExpense(op));
        break;
    }
  }
  const db = getDb();
  await db
    .insert(meta)
    .values({ key: appliedKey(envelope.id), value: "applied" })
    .onConflictDoUpdate({ target: meta.key, set: { value: "applied" } });
  return { id: envelope.id, skipped: false, results };
};

export const newWriteId = (): string => `write_${newId()}`;
