import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseWriteEnvelope, type WriteEnvelope } from "@fiscode/db/repo";
import { inboxFile } from "./guard.ts";

export const INBOX_DIR = "inbox";
export const APPLIED_DIR = "inbox/applied";
export const FAILED_DIR = "inbox/failed";

export const defaultInboxRoot = (): string =>
  process.env.FISCODE_INBOX ?? join(homedir(), ".local/share/fiscode");

export const inboxPath = (root: string) => join(root, INBOX_DIR);
export const appliedPath = (root: string) => join(root, APPLIED_DIR);
export const failedPath = (root: string) => join(root, FAILED_DIR);

const ensureDir = (dir: string) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
};

export const ensureInbox = (root: string): void => {
  ensureDir(inboxPath(root));
  ensureDir(appliedPath(root));
  ensureDir(failedPath(root));
};

const writePrivate = (file: string, text: string) => {
  writeFileSync(file, text, { encoding: "utf8", mode: 0o600 });
  chmodSync(file, 0o600);
};

/** Write one envelope as `inbox/<id>.json`. Same id overwrites the pending file. */
export const enqueueWrite = (root: string, envelope: WriteEnvelope): string => {
  parseWriteEnvelope(envelope);
  ensureInbox(root);
  const file = inboxFile(inboxPath(root), envelope.id);
  writePrivate(file, `${JSON.stringify(envelope, null, 2)}\n`);
  return file;
};

export type PendingList = { writes: WriteEnvelope[]; failed: string[] };

/** Read pending envelopes. A bad file moves to `inbox/failed/` and does not block the rest. */
export const listPendingWrites = (root: string): WriteEnvelope[] => listPending(root).writes;

export const listPending = (root: string): PendingList => {
  const dir = inboxPath(root);
  if (!existsSync(dir)) return { writes: [], failed: [] };
  ensureInbox(root);
  const writes: WriteEnvelope[] = [];
  const failed: string[] = [];
  for (const name of readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    const file = join(dir, name);
    try {
      writes.push(parseWriteEnvelope(JSON.parse(readFileSync(file, "utf8"))));
    } catch {
      const dest = join(failedPath(root), name);
      renameSync(file, dest);
      chmodSync(dest, 0o600);
      failed.push(name);
    }
  }
  return { writes, failed };
};

export const markInboxApplied = (root: string, id: string): void => {
  ensureInbox(root);
  const from = inboxFile(inboxPath(root), id);
  if (!existsSync(from)) return;
  const dest = inboxFile(appliedPath(root), id);
  renameSync(from, dest);
  chmodSync(dest, 0o600);
};
