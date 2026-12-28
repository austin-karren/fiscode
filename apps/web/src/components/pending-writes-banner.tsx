import { useEffect, useState } from "react";
import { Button } from "@fiscode/ui/components/button";

import {
  applyPendingExternalWrites,
  listPendingExternalWrites,
  type PendingWrites,
} from "../lib/inbox-ingest";

/** Shown when a script has queued writes. Nothing is applied until the user confirms. */
export function PendingWritesBanner() {
  const [pending, setPending] = useState<PendingWrites>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string>();

  useEffect(() => {
    let live = true;
    void listPendingExternalWrites()
      .then((next) => {
        if (live) setPending(next);
      })
      .catch((err: unknown) => {
        if (live) setNote(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, []);

  const count = pending?.envelopes.length ?? 0;
  if (count === 0 && !note) return null;

  return (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-md border px-3 py-2 text-sm"
    >
      <span className="grid flex-1 gap-0.5">
        <span>
          {count === 1 ? "1 external write is waiting" : `${count} external writes are waiting`}
        </span>
        <span className="text-muted-foreground">
          Nothing is applied until you confirm. These writes change clients, invoices, income or
          expenses.
        </span>
        {pending?.envelopes.map((envelope) => (
          <span key={envelope.id} className="text-muted-foreground">
            {envelope.id}: {envelope.writes.map((write) => write.op).join(", ")}
          </span>
        ))}
        {note ? <span className="text-destructive">{note}</span> : null}
      </span>
      {count > 0 ? (
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            if (!pending) return;
            setBusy(true);
            void applyPendingExternalWrites(pending)
              .then(() => {
                setPending({ envelopes: [], inbox: pending.inbox });
                window.location.reload();
              })
              .catch((err: unknown) => {
                setNote(err instanceof Error ? err.message : String(err));
                setBusy(false);
              });
          }}
        >
          Apply writes
        </Button>
      ) : null}
    </div>
  );
}
