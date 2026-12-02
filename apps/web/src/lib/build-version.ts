/** Inputs for the build label; vite.config.ts computes them and injects them with `define`. */
export interface BuildVersionInput {
  /** `VERCEL_GIT_COMMIT_SHA` (full sha) when building on Vercel. */
  vercelSha?: string;
  /** `git rev-parse --short HEAD`, when git is available. */
  gitSha?: string;
  /** ISO timestamp of the build. */
  builtAt: string;
  /** True on the Vite dev server. */
  isDev?: boolean;
}

/** Display string: "build <sha> · YYYY-MM-DD HH:mmZ" (UTC), or "dev · <sha>" on the dev server. */
export function formatBuildVersion({
  vercelSha,
  gitSha,
  builtAt,
  isDev = false,
}: BuildVersionInput): string {
  const sha = vercelSha?.slice(0, 7) || gitSha || "dev";
  if (isDev) return sha === "dev" ? "dev" : `dev · ${sha}`;
  return `build ${sha} · ${new Date(builtAt).toISOString().slice(0, 16).replace("T", " ")}Z`;
}
