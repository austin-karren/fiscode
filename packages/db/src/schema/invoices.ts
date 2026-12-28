import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// Sent invoices / accounts receivable. Cash-basis tax math never reads this
// table: an unpaid invoice is not income. Marking one paid creates (or links)
// an `income` row dated the day the money arrived.
export const invoice = sqliteTable(
  "invoice",
  {
    id: text("id").primaryKey(),
    number: text("number").notNull(),
    clientId: text("client_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    issuedDate: text("issued_date").notNull(),
    dueDate: text("due_date").notNull(),
    paymentMethod: text("payment_method"),
    notes: text("notes"),
    // 'unpaid' | 'paid' | 'void'. Overdue is unpaid and past due_date; it is
    // not stored, so a due date that arrives overnight needs no write.
    status: text("status").notNull().default("unpaid"),
    paidDate: text("paid_date"),
    incomeId: text("income_id"),
    deletedAt: text("deleted_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("invoice_issued_date_idx").on(t.issuedDate),
    index("invoice_client_idx").on(t.clientId),
    index("invoice_status_idx").on(t.status),
    uniqueIndex("invoice_number_live_idx")
      .on(t.number)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

export type InvoiceRow = typeof invoice.$inferSelect;
export type InvoiceInsert = typeof invoice.$inferInsert;
