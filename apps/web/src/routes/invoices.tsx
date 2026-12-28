import { useMemo, useState } from "react";
import { createFileRoute, useLoaderData, useLocation, useRouter } from "@tanstack/react-router";
import { Button } from "@fiscode/ui/components/button";
import { Input } from "@fiscode/ui/components/input";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@fiscode/ui/components/card";
import { Badge } from "@fiscode/ui/components/badge";
import { FormControl, FormItem, FormLabel, FormMessage } from "@fiscode/ui/components/form";
import {
  clientRepo,
  documentLinkRepo,
  invoiceDisplayStatus,
  invoiceRepo,
  outstandingCents,
} from "@fiscode/db";
import { cents, formatUSD, INVOICE_STATUS_LABELS, labelFor, todayIso } from "@fiscode/core";
import { useForm } from "@tanstack/react-form";
import { FileText } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";

import { Page } from "../components/page";
import { AttachDialog } from "../components/documents/attach-dialog";
import { rowAnchor } from "../lib/documents-links";
import { DataTable } from "../components/data-table";
import { TSFormField } from "../components/forms/ts-form-field";
import { SelectWithLabels } from "../components/forms/select-with-labels";
import { DatePicker, dateToIso, isoToDate } from "../components/forms/date-picker";
import { NoDataEmpty } from "../components/empty-states/no-data";
import { EnterToSubmitForm } from "../components/forms/enter-to-submit-form";
import { EditInvoiceDialog } from "../components/edit-invoice-dialog";
import { MarkInvoicePaidDialog } from "../components/mark-invoice-paid-dialog";
import { ParentName } from "../components/parent-name";
import { moneyAmount } from "../lib/field-schemas";
import { softDeleteWithUndo } from "../lib/soft-delete";
import { useToday } from "../lib/use-today";
import { formatDate } from "../lib/format-date";
import { SectionTitle } from "../components/section-title";
import { focusAfterRemoval } from "../lib/focus-after-removal";
import { recordLabel } from "../lib/record-label";
import { submitForm } from "../lib/submit-form";
import { netDaysDue, nextInvoiceNumber } from "../lib/invoice-number";

const fieldSchemas = {
  number: z.string().min(1, "Invoice number is required"),
  clientId: z.string().min(1, "Pick a client"),
  amount: moneyAmount,
  issuedDate: z.date({ message: "Pick a date" }),
  dueDate: z.date({ message: "Pick a date" }),
  paymentMethod: z.string(),
  notes: z.string(),
};
const invoiceFormSchema = z.object(fieldSchemas);

type Filter = "all" | "unpaid" | "paid" | "void";

export const Route = createFileRoute("/invoices")({
  loader: async () => {
    const invoices = await invoiceRepo.list();
    return {
      invoices,
      linkCounts: await documentLinkRepo.countsFor(
        "invoice",
        invoices.map((r) => r.id),
      ),
      clients: await clientRepo.listIncludingDeleted(),
    };
  },
  component: InvoicesPage,
});

function InvoicesPage() {
  const { invoices, clients: allClients, linkCounts } = useLoaderData({ from: "/invoices" });
  const hash = useLocation({ select: (l) => l.hash });
  const router = useRouter();
  const clients = allClients.filter((c) => !c.deletedAt);
  const today = useToday();
  const todayKey = todayIso();
  const [filter, setFilter] = useState<Filter>("all");

  const issuedDefault = today;
  const empty = {
    number: nextInvoiceNumber(invoices, dateToIso(issuedDefault)),
    clientId: clients[0]?.id ?? "",
    amount: "",
    issuedDate: issuedDefault as Date | undefined,
    dueDate: isoToDate(netDaysDue(dateToIso(issuedDefault), 30)),
    paymentMethod: "check",
    notes: "",
  };

  const form = useForm({
    defaultValues: empty,
    validators: { onSubmit: invoiceFormSchema },
    onSubmit: async ({ value, formApi }) => {
      await invoiceRepo.create({
        number: value.number.trim(),
        clientId: value.clientId,
        amountCents: moneyAmount.parse(value.amount),
        issuedDate: dateToIso(value.issuedDate!),
        dueDate: dateToIso(value.dueDate!),
        paymentMethod: value.paymentMethod.trim() || null,
        notes: value.notes.trim() || null,
        status: "unpaid",
        paidDate: null,
        incomeId: null,
        deletedAt: null,
      });
      toast.success("Invoice added. It is not income until you mark it paid.");
      const nextIssued = value.issuedDate ?? today;
      formApi.reset(
        {
          ...empty,
          number: nextInvoiceNumber(
            [...invoices, { number: value.number.trim() }],
            dateToIso(nextIssued),
          ),
          clientId: value.clientId,
          issuedDate: nextIssued,
          dueDate: isoToDate(netDaysDue(dateToIso(nextIssued), 30)),
          paymentMethod: value.paymentMethod,
        },
        { keepDefaultValues: true },
      );
      router.invalidate();
    },
  });

  const shown = useMemo(() => {
    const rows = invoices.slice().sort((a, b) => (a.issuedDate < b.issuedDate ? 1 : -1));
    if (filter === "all") return rows;
    return rows.filter((r) => r.status === filter);
  }, [invoices, filter]);

  const outstanding = outstandingCents(invoices);

  const remove = async (row: (typeof invoices)[number], from: HTMLElement) => {
    const refocus = focusAfterRemoval(from);
    await softDeleteWithUndo({
      repo: invoiceRepo,
      row,
      message: "Invoice deleted.",
      undoneMessage: "Invoice restored.",
      onChange: () => router.invalidate(),
    });
    await router.invalidate();
    refocus();
  };

  return (
    <Page
      title="Invoices"
      description="Sent invoices and accounts receivable. Unpaid amounts stay out of the tax estimate until the money arrives."
    >
      <Card>
        <CardHeader>
          <CardTitle>
            <SectionTitle>Outstanding</SectionTitle>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-2xl font-semibold tabular-nums">{formatUSD(cents(outstanding))}</p>
          <p className="text-sm text-muted-foreground">
            Unpaid invoices only. Paid and void invoices are not in this total.
          </p>
        </CardContent>
      </Card>

      <EnterToSubmitForm
        onSubmit={(e) => {
          e.preventDefault();
          void submitForm(form);
        }}
      >
        <Card>
          <CardHeader>
            <CardTitle>
              <SectionTitle>Add invoice</SectionTitle>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid items-start gap-3 pb-2 @sm:grid-cols-2 @4xl:grid-cols-4">
            <TSFormField
              form={form}
              name="number"
              requirement="required"
              validators={{ onBlur: fieldSchemas.number }}
            >
              {(field) => (
                <FormItem>
                  <FormLabel>Invoice number</FormLabel>
                  <FormControl>
                    <Input
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField
              form={form}
              name="clientId"
              requirement="required"
              validators={{ onBlur: fieldSchemas.clientId }}
            >
              {(field) => (
                <FormItem>
                  <FormLabel>Client</FormLabel>
                  <FormControl>
                    <SelectWithLabels
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onValueChange={(v) => field.handleChange(v)}
                      items={clients.map((c) => ({ value: c.id, label: c.name }))}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField
              form={form}
              name="amount"
              requirement="required"
              validators={{ onBlur: fieldSchemas.amount }}
            >
              {(field) => (
                <FormItem>
                  <FormLabel>Amount</FormLabel>
                  <FormControl>
                    <Input
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                      placeholder="$0.00"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField form={form} name="paymentMethod" requirement="optional">
              {(field) => (
                <FormItem>
                  <FormLabel>Payment method</FormLabel>
                  <FormControl>
                    <Input
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField
              form={form}
              name="issuedDate"
              requirement="required"
              validators={{ onBlur: fieldSchemas.issuedDate }}
            >
              {(field) => (
                <FormItem>
                  <FormLabel>Sent</FormLabel>
                  <FormControl>
                    <DatePicker
                      value={field.state.value as Date | undefined}
                      onBlur={field.handleBlur}
                      onValueChange={(d) => {
                        field.handleChange(d);
                        if (d) {
                          const iso = dateToIso(d);
                          form.setFieldValue("number", nextInvoiceNumber(invoices, iso));
                          form.setFieldValue("dueDate", isoToDate(netDaysDue(iso, 30)));
                        }
                      }}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField
              form={form}
              name="dueDate"
              requirement="required"
              validators={{ onBlur: fieldSchemas.dueDate }}
            >
              {(field) => (
                <FormItem>
                  <FormLabel>Due</FormLabel>
                  <FormControl>
                    <DatePicker
                      value={field.state.value as Date | undefined}
                      onBlur={field.handleBlur}
                      onValueChange={(d) => field.handleChange(d)}
                      disableFuture={false}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField form={form} name="notes" requirement="optional">
              {(field) => (
                <FormItem>
                  <FormLabel>Notes</FormLabel>
                  <FormControl>
                    <Input
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
          </CardContent>
          <CardFooter className="justify-end">
            <form.Subscribe selector={(s) => ({ isSubmitting: s.isSubmitting })}>
              {({ isSubmitting }) => (
                <Button type="submit" disabled={isSubmitting || clients.length === 0}>
                  {isSubmitting ? "Adding..." : "Add"}
                </Button>
              )}
            </form.Subscribe>
          </CardFooter>
        </Card>
      </EnterToSubmitForm>

      <div className="flex flex-wrap gap-2">
        {(["all", "unpaid", "paid", "void"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            size="sm"
            variant={filter === value ? "default" : "outline"}
            onClick={() => setFilter(value)}
          >
            {value === "all" ? "All" : labelFor(INVOICE_STATUS_LABELS, value)}
          </Button>
        ))}
      </div>

      {shown.length === 0 ? (
        <NoDataEmpty
          icon={FileText}
          title={invoices.length === 0 ? "No invoices yet" : "No invoices in this filter"}
          description={
            invoices.length === 0
              ? "Add a sent invoice above. Example: INV-2026-12-001, Stott Plumbing, $300.00, Net 30, paid by check."
              : "Try another filter, or add a new invoice above."
          }
        />
      ) : (
        <DataTable>
          <DataTable.Head>
            <DataTable.Row>
              <DataTable.HeaderCell>Number</DataTable.HeaderCell>
              <DataTable.HeaderCell>Client</DataTable.HeaderCell>
              <DataTable.HeaderCell>Sent</DataTable.HeaderCell>
              <DataTable.HeaderCell>Due</DataTable.HeaderCell>
              <DataTable.HeaderCell>Status</DataTable.HeaderCell>
              <DataTable.HeaderCell align="right">Amount</DataTable.HeaderCell>
              <DataTable.HeaderCell />
            </DataTable.Row>
          </DataTable.Head>
          <DataTable.Body>
            {shown.map((row) => {
              const display = invoiceDisplayStatus(row, todayKey);
              return (
                <DataTable.Row
                  key={row.id}
                  id={rowAnchor(row.id)}
                  highlighted={hash === rowAnchor(row.id)}
                >
                  <DataTable.Cell label="Number">{row.number}</DataTable.Cell>
                  <DataTable.Cell label="Client">
                    <ParentName parent={allClients.find((c) => c.id === row.clientId)} />
                  </DataTable.Cell>
                  <DataTable.Cell label="Sent">{formatDate(row.issuedDate)}</DataTable.Cell>
                  <DataTable.Cell label="Due">{formatDate(row.dueDate)}</DataTable.Cell>
                  <DataTable.Cell label="Status">
                    <Badge variant={display === "overdue" ? "destructive" : "secondary"}>
                      {labelFor(INVOICE_STATUS_LABELS, display)}
                    </Badge>
                  </DataTable.Cell>
                  <DataTable.Cell label="Amount" align="right">
                    {formatUSD(cents(row.amountCents))}
                  </DataTable.Cell>
                  <DataTable.Cell align="right">
                    <div className="inline-flex gap-1">
                      <MarkInvoicePaidDialog invoice={row} onSaved={() => router.invalidate()} />
                      <EditInvoiceDialog
                        invoice={row}
                        clients={allClients}
                        onSaved={() => router.invalidate()}
                      />
                      <AttachDialog
                        recordType="invoice"
                        recordId={row.id}
                        recordDate={row.issuedDate}
                        recordLabel={recordLabel.invoice(row)}
                        count={linkCounts[row.id] ?? 0}
                        onChanged={() => router.invalidate()}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={(e) => void remove(row, e.currentTarget)}
                      >
                        Delete <span className="sr-only">{recordLabel.invoice(row)}</span>
                      </Button>
                    </div>
                  </DataTable.Cell>
                </DataTable.Row>
              );
            })}
          </DataTable.Body>
        </DataTable>
      )}
    </Page>
  );
}
