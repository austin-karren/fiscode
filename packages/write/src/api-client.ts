import { createFetch } from "@better-fetch/fetch";
import { z } from "zod";

export const queuedSchema = z.object({ ok: z.literal(true), id: z.string() });
export const apiErrorSchema = z.object({ error: z.string() });

export type ApiFailure =
  | { kind: "network"; message: string }
  | { kind: "auth" }
  | { kind: "rejected"; message: string }
  | { kind: "server"; status: number };

export type PostResult = { ok: true; id: string } | { ok: false; failure: ApiFailure };

/**
 * One typed client for the local write API. Retry is off: a write is not
 * retried behind the user's back. `fetchImpl` is the injectable transport.
 */
export const createWriteClient = (opts: {
  baseURL: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}) =>
  createFetch({
    baseURL: opts.baseURL,
    auth: opts.token ? { type: "Bearer", token: opts.token } : undefined,
    timeout: opts.timeoutMs ?? 10_000,
    retry: { type: "linear", attempts: 0, delay: 0 },
    customFetchImpl: opts.fetchImpl,
    errorSchema: apiErrorSchema,
  });

export const postEnvelope = async (
  opts: Parameters<typeof createWriteClient>[0],
  envelope: unknown,
): Promise<PostResult> => {
  const $fetch = createWriteClient(opts);
  try {
    const { data, error } = await $fetch("/local-api/writes", {
      method: "POST",
      body: envelope as Record<string, unknown>,
      output: queuedSchema,
    });
    if (!error) return { ok: true, id: data!.id };
    if (error.status === 401) return { ok: false, failure: { kind: "auth" } };
    if (error.status === 400) {
      const message = (error as { error?: string }).error ?? error.statusText;
      return { ok: false, failure: { kind: "rejected", message } };
    }
    if (error.status >= 500 || error.status === 0) {
      return { ok: false, failure: { kind: "server", status: error.status } };
    }
    return { ok: false, failure: { kind: "server", status: error.status } };
  } catch (err) {
    return {
      ok: false,
      failure: { kind: "network", message: err instanceof Error ? err.message : String(err) },
    };
  }
};
