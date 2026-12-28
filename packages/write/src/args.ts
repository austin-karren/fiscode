export class UsageError extends Error {
  override readonly name = "UsageError";
}

export type FlagSpec = {
  /** long name (without --) -> short letter (without -), or "" for none */
  value: Record<string, string>;
  bool: Record<string, string>;
};

export type Parsed = {
  positionals: string[];
  values: Map<string, string>;
  bools: Set<string>;
};

/** Small argv parser: `--flag v`, `--flag=v`, `-c v`, `-jy`, `--`, and `-` as a positional. */
export const parseArgs = (argv: string[], spec: FlagSpec): Parsed => {
  const shortToLong = new Map<string, { name: string; takes: boolean }>();
  for (const [n, s] of Object.entries(spec.value))
    if (s) shortToLong.set(s, { name: n, takes: true });
  for (const [n, s] of Object.entries(spec.bool))
    if (s) shortToLong.set(s, { name: n, takes: false });
  const out: Parsed = { positionals: [], values: new Map(), bools: new Set() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      out.positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = a.slice(2, eq < 0 ? undefined : eq);
      if (name in spec.bool) {
        out.bools.add(name);
      } else if (name in spec.value) {
        const v = eq >= 0 ? a.slice(eq + 1) : argv[++i];
        if (v === undefined) throw new UsageError(`--${name} needs a value`);
        out.values.set(name, v);
      } else {
        throw new UsageError(`unknown flag --${name}`);
      }
    } else if (a.length > 1 && a.startsWith("-") && !/^-\d/.test(a)) {
      for (let k = 1; k < a.length; k++) {
        const def = shortToLong.get(a[k]!);
        if (!def) throw new UsageError(`unknown flag -${a[k]}`);
        if (!def.takes) {
          out.bools.add(def.name);
          continue;
        }
        const rest = a.slice(k + 1);
        const v = rest || argv[++i];
        if (v === undefined) throw new UsageError(`-${a[k]} needs a value`);
        out.values.set(def.name, v);
        break;
      }
    } else {
      out.positionals.push(a);
    }
  }
  return out;
};
