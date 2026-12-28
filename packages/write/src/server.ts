import { Hono } from "hono";
import { parseWriteEnvelope, WriteError } from "@fiscode/db/repo";
import { enqueueWrite, listPending, markInboxApplied } from "./inbox.ts";
import { MAX_BODY_BYTES, assertWriteId, hostAllowed, originAllowed, tokensMatch } from "./guard.ts";

/**
 * Local-only write API. Bind it to 127.0.0.1. A token is required. It never
 * opens the browser's OPFS sqlite file: it only queues validated envelopes.
 */
export const createWriteApp = (inboxRoot: string, token: string) => {
  if (!token) throw new Error("FISCODE_WRITE_TOKEN is required");
  const app = new Hono();

  app.use("*", async (c, next) => {
    const host = c.req.header("host");
    if (!hostAllowed(host)) return c.json({ error: "host not allowed" }, 403);
    if (!originAllowed(c.req.header("origin"), host)) {
      return c.json({ error: "origin not allowed" }, 403);
    }
    const got = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!tokensMatch(got, token)) return c.json({ error: "unauthorized" }, 401);
    await next();
  });

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/local-api/writes/pending", (c) => c.json(listPending(inboxRoot)));

  app.post("/local-api/writes", async (c) => {
    const type = c.req.header("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/json")) {
      return c.json({ error: "content-type must be application/json" }, 415);
    }
    const length = Number(c.req.header("content-length") ?? "0");
    if (length > MAX_BODY_BYTES) return c.json({ error: "body too large" }, 413);
    try {
      const raw = await c.req.text();
      if (raw.length > MAX_BODY_BYTES) return c.json({ error: "body too large" }, 413);
      const body = parseWriteEnvelope(JSON.parse(raw));
      const file = enqueueWrite(inboxRoot, body);
      return c.json({ ok: true, id: body.id, file }, 201);
    } catch (err) {
      const message = err instanceof WriteError || err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.post("/local-api/writes/:id/ack", (c) => {
    try {
      const id = assertWriteId(c.req.param("id"));
      markInboxApplied(inboxRoot, id);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  return app;
};
