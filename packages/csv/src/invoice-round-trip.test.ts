import { describe, expect, it } from "vitest";
import { exampleBundle } from "./example.ts";
import { exportBundle } from "./export.ts";
import { parseCsv } from "./import.ts";
import { emptyBundle } from "./bundle-types.ts";

describe("invoice CSV round-trip", () => {
  it("exports and imports the example unpaid invoice", () => {
    const csv = exportBundle(exampleBundle(), { scope: "full" });
    expect(csv).toContain("# Invoices");
    expect(csv).toContain("INV-2026-12-001");
    const { bundle, validationErrors } = parseCsv(csv);
    expect(validationErrors).toEqual([]);
    expect(bundle.invoices).toEqual(exampleBundle().invoices);
    expect(exportBundle(bundle, { scope: "full" })).toBe(csv);
  });

  it("a v6 file with no invoice rows imports with invoices empty", () => {
    const v6 = exportBundle({ ...exampleBundle(), invoices: [] }, { scope: "full" }).replace(
      "schema: v7",
      "schema: v6",
    );
    const { bundle, validationErrors, provenance } = parseCsv(v6);
    expect(validationErrors).toEqual([]);
    expect(provenance.schema).toBe("v6");
    expect(bundle.invoices).toEqual([]);
  });

  it("the yearly file includes the unpaid December invoice and still lists cash income separately", () => {
    const yearly = exportBundle(exampleBundle(), { scope: "yearly", year: 2026 });
    expect(yearly).toContain("INV-2026-12-001");
    const { bundle } = parseCsv(yearly);
    expect(bundle.invoices).toHaveLength(1);
    expect(bundle.income.every((r) => r.amountCents !== 300_00 || r.date !== "2026-12-21")).toBe(
      true,
    );
  });

  it("emptyBundle starts with no invoices", () => {
    expect(emptyBundle().invoices).toEqual([]);
  });
});
