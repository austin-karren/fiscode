import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@fiscode/ui/components/dialog";
import { Button } from "@fiscode/ui/components/button";
import { Input } from "@fiscode/ui/components/input";
import { FormControl, FormItem, FormLabel, FormMessage } from "@fiscode/ui/components/form";
import { invoiceRepo } from "@fiscode/db";
import type { ClientRow, InvoiceRow } from "@fiscode/csv";
import { cents, formatUSD } from "@fiscode/core";
import { useForm } from "@tanstack/react-form";
import { toast } from "sonner";
import { z } from "zod";

import { moneyAmount } from "../lib/field-schemas";
import { TSFormField } from "./forms/ts-form-field";
import { DatePicker, dateToIso, isoToDate } from "./forms/date-picker";
import { SelectWithLabels } from "./forms/select-with-labels";
import { EnterToSubmitForm } from "./forms/enter-to-submit-form";
import { pickableParents } from "./parent-name";
import { useToday } from "../lib/use-today";
import { noChangesToSave, useEditDialog } from "../hooks/use-edit-dialog";
import { LinkedDocuments } from "./documents/linked-documents";
import { recordLabel } from "../lib/record-label";
import { submitForm } from "../lib/submit-form";

const editSchema = z.object({
  number: z.string().min(1, "Invoice number is required"),
  clientId: z.string().min(1, "Pick a client"),
  amount: moneyAmount,
  issuedDate: z.date({ message: "Pick a date" }),
  dueDate: z.date({ message: "Pick a date" }),
  paymentMethod: z.string(),
  notes: z.string(),
  status: z.enum(["unpaid", "paid", "void"]),
});

export function EditInvoiceDialog({
  invoice,
  clients,
  onSaved,
}: {
  invoice: InvoiceRow;
  clients: ClientRow[];
  onSaved: () => void;
}) {
  const today = useToday();
  const form = useForm({
    defaultValues: {
      number: invoice.number,
      clientId: invoice.clientId,
      amount: formatUSD(cents(invoice.amountCents)).replace(/[$,]/g, ""),
      issuedDate: isoToDate(invoice.issuedDate) ?? today,
      dueDate: isoToDate(invoice.dueDate) ?? today,
      paymentMethod: invoice.paymentMethod ?? "",
      notes: invoice.notes ?? "",
      status: (invoice.status as "unpaid" | "paid" | "void") ?? "unpaid",
    },
    validators: { onSubmit: editSchema },
    onSubmit: async ({ value, formApi }) => {
      if (noChangesToSave(formApi)) return setOpen(false);
      await invoiceRepo.update(invoice.id, {
        number: value.number.trim(),
        clientId: value.clientId,
        amountCents: moneyAmount.parse(value.amount),
        issuedDate: dateToIso(value.issuedDate!),
        dueDate: dateToIso(value.dueDate!),
        paymentMethod: value.paymentMethod.trim() || null,
        notes: value.notes.trim() || null,
        status: value.status,
      });
      toast.success("Invoice updated.");
      setOpen(false);
      onSaved();
    },
  });
  const { open, setOpen, onOpenChange } = useEditDialog(form);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button variant="ghost" size="sm">
            Edit <span className="sr-only">{recordLabel.invoice(invoice)}</span>
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit invoice</DialogTitle>
          <DialogDescription>
            Unpaid invoices are not income. Mark paid from the list when the check arrives.
          </DialogDescription>
        </DialogHeader>
        <EnterToSubmitForm
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm(form);
          }}
        >
          <div className="grid gap-3">
            <TSFormField form={form} name="number" requirement="required">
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
            <TSFormField form={form} name="clientId" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Client</FormLabel>
                  <FormControl>
                    <SelectWithLabels
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onValueChange={(v) => field.handleChange(v)}
                      items={pickableParents(clients, invoice.clientId).map((c) => ({
                        value: c.id,
                        label: c.name,
                      }))}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField form={form} name="amount" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Amount</FormLabel>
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
            <TSFormField form={form} name="issuedDate" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Sent</FormLabel>
                  <FormControl>
                    <DatePicker
                      value={field.state.value as Date | undefined}
                      onBlur={field.handleBlur}
                      onValueChange={(d) => field.handleChange(d ?? new Date())}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <TSFormField form={form} name="dueDate" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Due</FormLabel>
                  <FormControl>
                    <DatePicker
                      value={field.state.value as Date | undefined}
                      onBlur={field.handleBlur}
                      onValueChange={(d) => field.handleChange(d ?? new Date())}
                      disableFuture={false}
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
            <TSFormField form={form} name="status" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Status</FormLabel>
                  <FormControl>
                    <SelectWithLabels
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onValueChange={(v) => field.handleChange(v as "unpaid" | "paid" | "void")}
                      items={[
                        { value: "unpaid", label: "Unpaid" },
                        { value: "paid", label: "Paid" },
                        { value: "void", label: "Void" },
                      ]}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
            <LinkedDocuments recordType="invoice" recordId={invoice.id} onChanged={onSaved} />
          </div>
          <DialogFooter>
            <Button type="submit">Save</Button>
          </DialogFooter>
        </EnterToSubmitForm>
      </DialogContent>
    </Dialog>
  );
}
