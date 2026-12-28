import { describe, expect, it } from "vitest";
import { netDaysDue, nextInvoiceNumber } from "./invoice-number";

describe("nextInvoiceNumber", () => {
  it("starts at 001 for a month with no invoices", () => {
    expect(nextInvoiceNumber([], "2026-12-21")).toBe("INV-2026-12-001");
  });

  it("increments the highest number already used that month", () => {
    expect(
      nextInvoiceNumber(
        [{ number: "INV-2026-12-001" }, { number: "INV-2026-11-009" }],
        "2026-12-21",
      ),
    ).toBe("INV-2026-12-002");
  });
});

describe("netDaysDue", () => {
  it("adds 30 days across a month boundary", () => {
    expect(netDaysDue("2026-12-21", 30)).toBe("2027-01-20");
  });
});
