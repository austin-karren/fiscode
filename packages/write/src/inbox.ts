import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { parseWriteEnvelope, type WriteEnvelope } from "@fiscode/db/repo";

export const INBOX_DIR = "inbox";
export const APPLIED_DIR = "inbox/applied";

export const inboxPath = (root: string) => join(root, INBOX_DIR);
export const appliedPath = (root: string) => join(root, APPLIED_DIR);

export const ensureInbox = (root: string): void => {
  mkdirSync(inboxPath(root), { recursive: true });
  mkdirSync(appliedPath(root), { recursive: true });
};

/** Write one envelope as `inbox/<id>.json`. Same id overwrites the pending file. */
export const enqueueWrite = (root: string, envelope: WriteEnvelope): string => {
  parseWriteEnvelope(envelope);
  ensureInbox(root);
  const file = join(inboxPath(root), `${envelope.id}.json`);
  writeFileSync(file, `${JSON.stringify(envelope, null, 2)}\n`, "utf8");
  return file;
};

export const listPendingWrites = (root: string): WriteEnvelope[] => {
  const dir = inboxPath(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => parseWriteEnvelope(JSON.parse(readFileSync(join(dir, name), "utf8"))));
};

export const markInboxApplied = (root: string, id: string): void => {
  ensureInbox(root);
  const from = join(inboxPath(root), `${id}.json`);
  if (!existsSync(from)) return;
  renameSync(from, join(appliedPath(root), `${id}.json`));
};

/** Envelopes already merged by the app (`inbox/applied`). Unreadable files are skipped. */
export const listAppliedWrites = (root: string): WriteEnvelope[] => {
  const dir = appliedPath(root);
  if (!existsSync(dir)) return [];
  const out: WriteEnvelope[] = [];
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    try {
      out.push(parseWriteEnvelope(JSON.parse(readFileSync(join(dir, name), "utf8"))));
    } catch {
      // a bad file must not hide the rest
    }
  }
  return out;
};
