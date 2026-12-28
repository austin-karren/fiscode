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
import type { InvoiceRow } from "@fiscode/csv";
import { cents, formatUSD } from "@fiscode/core";
import { useForm } from "@tanstack/react-form";
import { toast } from "sonner";
import { z } from "zod";

import { TSFormField } from "./forms/ts-form-field";
import { DatePicker, dateToIso } from "./forms/date-picker";
import { EnterToSubmitForm } from "./forms/enter-to-submit-form";
import { useToday } from "../lib/use-today";
import { useEditDialog } from "../hooks/use-edit-dialog";
import { recordLabel } from "../lib/record-label";
import { submitForm } from "../lib/submit-form";

const schema = z.object({
  paidDate: z.date({ message: "Pick the date the money arrived" }),
  paymentMethod: z.string(),
});

export function MarkInvoicePaidDialog({
  invoice,
  onSaved,
}: {
  invoice: InvoiceRow;
  onSaved: () => void;
}) {
  const today = useToday();
  const form = useForm({
    defaultValues: {
      paidDate: today as Date | undefined,
      paymentMethod: invoice.paymentMethod ?? "",
    },
    validators: { onSubmit: schema },
    onSubmit: async ({ value }) => {
      await invoiceRepo.markPaid(invoice.id, {
        paidDate: dateToIso(value.paidDate!),
        paymentMethod: value.paymentMethod.trim() || invoice.paymentMethod,
      });
      toast.success(
        `${invoice.number} marked paid. ${formatUSD(cents(invoice.amountCents))} is now income on ${dateToIso(value.paidDate!)}.`,
      );
      setOpen(false);
      onSaved();
    },
  });
  const { open, setOpen, onOpenChange } = useEditDialog(form);

  if (invoice.status !== "unpaid") return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger
        render={
          <Button variant="ghost" size="sm">
            Mark paid <span className="sr-only">{recordLabel.invoice(invoice)}</span>
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark {invoice.number} paid</DialogTitle>
          <DialogDescription>
            Records the received date and adds one income row. Unpaid invoices stay out of the tax
            estimate until this step.
          </DialogDescription>
        </DialogHeader>
        <EnterToSubmitForm
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm(form);
          }}
        >
          <div className="grid gap-3">
            <TSFormField form={form} name="paidDate" requirement="required">
              {(field) => (
                <FormItem>
                  <FormLabel>Received</FormLabel>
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
            <TSFormField form={form} name="paymentMethod" requirement="optional">
              {(field) => (
                <FormItem>
                  <FormLabel>Payment method</FormLabel>
                  <FormControl>
                    <Input
                      value={field.state.value}
                      onChange={(e) => field.handleChange(e.target.value)}
                      onBlur={field.handleBlur}
                      placeholder="check"
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            </TSFormField>
          </div>
          <DialogFooter>
            <Button type="submit">Mark paid</Button>
          </DialogFooter>
        </EnterToSubmitForm>
      </DialogContent>
    </Dialog>
  );
}
