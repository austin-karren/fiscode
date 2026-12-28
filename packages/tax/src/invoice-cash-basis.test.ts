import { describe, expect, it } from "vitest";
import { exampleBundle, type Bundle } from "@fiscode/csv";
import { estimateBundleYear } from "./bundle-year.ts";

const deriveYear = (b: Bundle, year: number) => estimateBundleYear(b, year).derived;

describe("unpaid invoices are not cash-basis income", () => {
  it("the example unpaid Stott invoice does not change 2026 gross 1099", () => {
    const withInvoice = exampleBundle();
    const without = { ...withInvoice, invoices: [] };
    expect(deriveYear(withInvoice, 2026).gross1099).toBe(deriveYear(without, 2026).gross1099);
  });

  it("marking that invoice paid is income only on the received date, once", () => {
    const b = exampleBundle();
    const inv = b.invoices[0]!;
    b.invoices = [
      {
        ...inv,
        status: "paid",
        paidDate: "2027-01-15",
        incomeId: "in_from_invoice",
      },
    ];
    b.income = [
      ...b.income,
      {
        id: "in_from_invoice",
        date: "2027-01-15",
        clientId: inv.clientId,
        amountCents: inv.amountCents,
        sourceType: "1099",
        kind: "recurring",
        description: inv.number,
        notes: "check",
        createdAt: inv.createdAt,
        updatedAt: inv.updatedAt,
        deletedAt: null,
      },
    ];
    expect(deriveYear(b, 2026).gross1099).toBe(deriveYear(exampleBundle(), 2026).gross1099);
    expect(deriveYear(b, 2027).gross1099).toBe(300_00);
  });
});
