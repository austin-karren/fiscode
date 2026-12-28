import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

const client = { id: "c_stott", name: "Stott Plumbing", deletedAt: null };
const unpaid = {
  id: "inv_1",
  number: "INV-2026-12-001",
  clientId: "c_stott",
  amountCents: 300_00,
  issuedDate: "2026-12-21",
  dueDate: "2027-01-20",
  paymentMethod: "check",
  notes: "Net 30",
  status: "unpaid",
  paidDate: null,
  incomeId: null,
  deletedAt: null,
};

const { create, markPaid, invalidate } = vi.hoisted(() => ({
  create: vi.fn(async (_row: Record<string, unknown>) => undefined),
  markPaid: vi.fn(async () => undefined),
  invalidate: vi.fn(),
}));

vi.mock("@fiscode/db", () => ({
  getVaultMigrationState: (
    (done) => () =>
      done
  )({ phase: "done" }),
  onVaultMigrationState: () => () => {},
  invoiceRepo: {
    list: async () => [],
    create,
    update: vi.fn(),
    softDelete: vi.fn(async () => true),
    revertTo: vi.fn(),
    markPaid,
  },
  clientRepo: { listIncludingDeleted: async () => [] },
  documentLinkRepo: { forRecord: async () => [], countsFor: async () => ({}) },
  invoiceDisplayStatus: (row: { status: string; dueDate: string }, today: string) =>
    row.status === "unpaid" && row.dueDate < today ? "overdue" : row.status,
  outstandingCents: (
    rows: Array<{ status: string; amountCents: number; deletedAt: string | null }>,
  ) =>
    rows
      .filter((r) => r.deletedAt === null && r.status === "unpaid")
      .reduce((sum, r) => sum + r.amountCents, 0),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useLoaderData: () => ({
    invoices: [unpaid],
    clients: [client],
    linkCounts: {},
  }),
  useLocation: () => "",
  useRouter: () => ({ invalidate }),
}));

import { Route } from "./invoices";

const InvoicesPage = Route.options.component!;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Invoices page", () => {
  it("shows the Stott invoice, outstanding total, and unpaid status", () => {
    render(
      <>
        <InvoicesPage />
        <Toaster />
      </>,
    );
    expect(screen.getByText("INV-2026-12-001")).toBeInTheDocument();
    expect(screen.getAllByText("Stott Plumbing").length).toBeGreaterThan(0);
    expect(screen.getAllByText("$300.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unpaid").length).toBeGreaterThan(0);
  });

  it("filters to unpaid invoices", () => {
    render(<InvoicesPage />);
    fireEvent.click(screen.getByRole("button", { name: "Unpaid" }));
    expect(screen.getByText("INV-2026-12-001")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Paid" }));
    expect(screen.queryByText("INV-2026-12-001")).not.toBeInTheDocument();
  });

  it("adds an invoice from the form", async () => {
    render(
      <>
        <InvoicesPage />
        <Toaster />
      </>,
    );
    fireEvent.change(screen.getByPlaceholderText("$0.00"), { target: { value: "300.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0]).toMatchObject({
      clientId: "c_stott",
      amountCents: 300_00,
      status: "unpaid",
    });
  });
});
