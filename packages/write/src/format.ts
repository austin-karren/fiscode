import { formatUSD, type Cents } from "@fiscode/core";

export type Align = "left" | "right";
export type Column<T> = {
  header: string;
  align?: Align;
  /** Shrinkable columns are truncated with an ellipsis when the table is too wide. */
  shrink?: boolean;
  get: (row: T) => string;
  /** Optional ANSI color for the (already padded) cell. */
  color?: (row: T) => "red" | "yellow" | "green" | undefined;
};

export type RenderOptions = {
  columns: number;
  color: boolean;
};

const ANSI = { red: "\x1b[31m", yellow: "\x1b[33m", green: "\x1b[32m", dim: "\x1b[2m" } as const;
export const paint = (on: boolean, color: keyof typeof ANSI, text: string) =>
  on ? `${ANSI[color]}${text}${"\x1b[0m"}` : text;

export const money = (cents: number): string => formatUSD(cents as Cents);

export const truncate = (text: string, width: number): string =>
  text.length <= width ? text : width <= 1 ? "…".slice(0, width) : `${text.slice(0, width - 1)}…`;

const pad = (text: string, width: number, align: Align) =>
  align === "right" ? text.padStart(width) : text.padEnd(width);

/** Colors only on a TTY, and never when NO_COLOR is set. FORCE_COLOR overrides the TTY check. */
export const wantColor = (isTTY: boolean, env: Record<string, string | undefined>): boolean => {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") {
    return true;
  }
  return isTTY;
};

const GAP = "  ";
const MIN_SHRUNK = 6;

/**
 * Aligned table, right-aligned where asked, truncated to `columns`. `footer` rows
 * are cells keyed by column index (used for totals).
 */
export const renderTable = <T>(
  cols: Column<T>[],
  rows: T[],
  opts: RenderOptions,
  footers: Array<Record<number, string>> = [],
): string => {
  const cells = rows.map((r) => cols.map((c) => c.get(r)));
  const widths = cols.map((c, i) =>
    Math.max(
      c.header.length,
      ...cells.map((r) => r[i]!.length),
      ...footers.map((f) => (f[i] ?? "").length),
    ),
  );
  const total = () => widths.reduce((a, b) => a + b, 0) + GAP.length * (cols.length - 1);
  // Shrink the widest shrinkable column first; fixed columns (amount, id) never move.
  while (total() > opts.columns) {
    let pick = -1;
    cols.forEach((c, i) => {
      if (c.shrink && widths[i]! > MIN_SHRUNK && (pick < 0 || widths[i]! > widths[pick]!)) pick = i;
    });
    if (pick < 0) break;
    widths[pick]!--;
  }
  const line = (get: (i: number) => string, color?: (i: number) => string | undefined) =>
    cols
      .map((c, i) => {
        const text = pad(truncate(get(i), widths[i]!), widths[i]!, c.align ?? "left");
        const tint = color?.(i);
        return tint ? paint(opts.color, tint as keyof typeof ANSI, text) : text;
      })
      .join(GAP)
      .trimEnd();
  const out = [
    line(
      (i) => cols[i]!.header,
      () => "dim",
    ),
  ];
  rows.forEach((row, r) =>
    out.push(
      line(
        (i) => cells[r]![i]!,
        (i) => cols[i]!.color?.(row),
      ),
    ),
  );
  for (const f of footers) out.push(line((i) => f[i] ?? ""));
  return out.join("\n");
};

// ─── Dates ──────────────────────────────────────────────────────────────────
export const isoToday = (now: Date = new Date()): string => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
};

export const isRealDate = (iso: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

export const addDays = (iso: string, days: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export const daysBetween = (fromIso: string, toIso: string): number =>
  Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
