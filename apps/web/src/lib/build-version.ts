/** Inputs for the build label; vite.config.ts computes them and injects them with `define`. */
export interface BuildVersionInput {
  /** `VERCEL_GIT_COMMIT_SHA` (full sha) when building on Vercel. */
  vercelSha?: string;
  /** `git rev-parse --short HEAD`, when git is available. */
  gitSha?: string;
  /** ISO timestamp of the build; omitted or invalid means the date is left out. */
  builtAt?: string;
  /** True on the Vite dev server. */
  isDev?: boolean;
}

const clean = (value: string | undefined): string | undefined => value?.trim() || undefined;

/**
 * Display string: "build <sha> · YYYY-MM-DD HH:mmZ" (UTC), or "dev · <sha>" on the dev server.
 * Never throws: an unknown sha reads "unknown" (plain "dev" in dev); a bad date is dropped.
 */
export function formatBuildVersion({
  vercelSha,
  gitSha,
  builtAt,
  isDev = false,
}: BuildVersionInput): string {
  const sha = clean(vercelSha)?.slice(0, 7) ?? clean(gitSha);
  if (isDev) return sha ? `dev · ${sha}` : "dev";
  const built = builtAt === undefined ? new Date(Number.NaN) : new Date(builtAt);
  const label = `build ${sha ?? "unknown"}`;
  if (Number.isNaN(built.getTime())) return label;
  return `${label} · ${built.toISOString().slice(0, 16).replace("T", " ")}Z`;
}
