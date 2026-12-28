import { Hono } from "hono";
import { parseWriteEnvelope, WriteError } from "@fiscode/db/repo";
import { enqueueWrite, listPendingWrites, markInboxApplied } from "./inbox.ts";

/**
 * Local-only write API. Bind it to 127.0.0.1. It never opens the browser's
 * OPFS sqlite file: it only queues validated envelopes the web app merges.
 */
export const createWriteApp = (inboxRoot: string, token?: string) => {
  const app = new Hono();

  app.use("*", async (c, next) => {
    if (token) {
      const got = c.req.header("authorization");
      if (got !== `Bearer ${token}`) return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });

  app.get("/healthz", (c) => c.text("ok"));

  app.get("/local-api/writes/pending", (c) => c.json({ writes: listPendingWrites(inboxRoot) }));

  app.post("/local-api/writes", async (c) => {
    try {
      const body = parseWriteEnvelope(await c.req.json());
      const file = enqueueWrite(inboxRoot, body);
      return c.json({ ok: true, id: body.id, file }, 201);
    } catch (err) {
      const message = err instanceof WriteError || err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

  app.post("/local-api/writes/:id/ack", (c) => {
    markInboxApplied(inboxRoot, c.req.param("id"));
    return c.json({ ok: true });
  });

  return app;
};
