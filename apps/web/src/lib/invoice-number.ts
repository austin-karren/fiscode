/** Next `INV-YYYY-MM-NNN` for the month of `issuedDate`, from numbers already used. */
export const nextInvoiceNumber = (
  existing: ReadonlyArray<{ number: string }>,
  issuedDate: string,
): string => {
  const prefix = `INV-${issuedDate.slice(0, 7)}-`;
  const used = existing
    .map((r) => r.number)
    .filter((n) => n.startsWith(prefix))
    .map((n) => Number(n.slice(prefix.length)))
    .filter((n) => Number.isInteger(n) && n > 0);
  const next = (used.length === 0 ? 0 : Math.max(...used)) + 1;
  return `${prefix}${String(next).padStart(3, "0")}`;
};

/** Net 30: due 30 days after the sent date. */
export const netDaysDue = (issuedDate: string, days: number): string => {
  const [y, m, d] = issuedDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
};
