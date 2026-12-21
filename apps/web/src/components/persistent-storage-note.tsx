import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@fiscode/ui/components/card";
import { Button } from "@fiscode/ui/components/button";

import { readPersisted, requestPersisted, type PersistState } from "../lib/persistent-storage";
import { SectionTitle } from "./section-title";

const LINES: Record<PersistState, string> = {
  granted: "Protected: the browser will not clear this site's data when it is short of space.",
  "not-granted":
    "Not protected: the browser may clear this site's data if the device is short of space. Keep a backup or a vault folder.",
  unsupported: "This browser doesn't report whether the data is protected. Keep a backup.",
};

/** Asks the browser to keep fiscode's data (persist()) and says whether it agreed. */
export function PersistentStorageNote() {
  const [state, setState] = useState<PersistState>();
  useEffect(() => {
    let live = true;
    void (async () => {
      const already = await readPersisted();
      const next = already === "not-granted" ? await requestPersisted() : already;
      if (live) setState(next);
    })();
    return () => {
      live = false;
    };
  }, []);
  if (!state) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <SectionTitle>Browser storage</SectionTitle>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <p role="status" className="text-sm" data-persisted={state}>
          {LINES[state]}
        </p>
        {state === "not-granted" ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => void requestPersisted().then(setState)}
          >
            Ask again
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
