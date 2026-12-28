import {
  applyWriteEnvelope,
  isNotFound,
  parseWriteEnvelope,
  pickedFolderHandle,
  vaultPermissionState,
  type VaultDirHandle,
  type WriteEnvelope,
} from "@fiscode/db";

declare const __FISCODE_WRITE_TOKEN__: string;

const PENDING = "/local-api/writes/pending";

const writeHeaders = (): HeadersInit => {
  const token = typeof __FISCODE_WRITE_TOKEN__ === "string" ? __FISCODE_WRITE_TOKEN__ : "";
  return token ? { authorization: `Bearer ${token}` } : {};
};

const readJsonFile = async (dir: VaultDirHandle, name: string): Promise<unknown> => {
  const file = await (await dir.getFileHandle(name)).getFile();
  return JSON.parse(await file.text());
};

const listJson = async (dir: VaultDirHandle): Promise<string[]> => {
  const names: string[] = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === "file" && name.endsWith(".json")) names.push(name);
  }
  return names.sort();
};

const moveFile = async (fromDir: VaultDirHandle, toDir: VaultDirHandle, name: string) => {
  const from = await fromDir.getFileHandle(name);
  const text = await (await from.getFile()).text();
  const dest = await toDir.getFileHandle(name, { create: true });
  const writable = await dest.createWritable();
  await writable.write(new Blob([text]));
  await writable.close();
  await fromDir.removeEntry(name);
};

/** Pending envelopes from the local write API, when this origin serves it. */
export const pendingFromLocalApi = async (): Promise<WriteEnvelope[]> => {
  try {
    const res = await fetch(PENDING, { cache: "no-store", headers: writeHeaders() });
    if (!res.ok) return [];
    const body = (await res.json()) as { writes?: unknown[] };
    const envelopes: WriteEnvelope[] = [];
    for (const row of body.writes ?? []) {
      try {
        envelopes.push(parseWriteEnvelope(row));
      } catch {
        // A bad row is skipped; the next pending read quarantines the file.
      }
    }
    return envelopes;
  } catch {
    return [];
  }
};

export const ackLocalApi = async (id: string): Promise<void> => {
  try {
    await fetch(`/local-api/writes/${encodeURIComponent(id)}/ack`, {
      method: "POST",
      headers: writeHeaders(),
    });
  } catch {
    // Hosted fiscode.app has no local API; the vault folder path acks instead.
  }
};

/** Pending envelopes in the picked vault folder's `inbox/`. Bad files move to `inbox/failed/`. */
export const pendingFromVaultInbox = async (): Promise<{
  envelopes: WriteEnvelope[];
  inbox: VaultDirHandle | undefined;
}> => {
  const folder = pickedFolderHandle();
  if (!folder) return { envelopes: [], inbox: undefined };
  if ((await vaultPermissionState()) !== "granted") return { envelopes: [], inbox: undefined };
  try {
    const inbox = await folder.getDirectoryHandle("inbox");
    const envelopes: WriteEnvelope[] = [];
    for (const name of await listJson(inbox)) {
      try {
        envelopes.push(parseWriteEnvelope(await readJsonFile(inbox, name)));
      } catch {
        const failed = await inbox.getDirectoryHandle("failed", { create: true });
        await moveFile(inbox, failed, name);
      }
    }
    return { envelopes, inbox };
  } catch (err) {
    if (isNotFound(err)) return { envelopes: [], inbox: undefined };
    throw err;
  }
};

export const moveToApplied = async (inbox: VaultDirHandle, id: string): Promise<void> => {
  try {
    const applied = await inbox.getDirectoryHandle("applied", { create: true });
    await moveFile(inbox, applied, `${id}.json`);
  } catch {
    // A missing file means another tab already applied it.
  }
};

export type PendingWrites = {
  envelopes: WriteEnvelope[];
  inbox: VaultDirHandle | undefined;
};

/** Queued writes waiting for the user to apply them. Nothing is written until then. */
export const listPendingExternalWrites = async (): Promise<PendingWrites> => {
  const fromApi = await pendingFromLocalApi();
  const fromVault = await pendingFromVaultInbox();
  const seen = new Set<string>();
  const envelopes: WriteEnvelope[] = [];
  for (const envelope of [...fromApi, ...fromVault.envelopes]) {
    if (seen.has(envelope.id)) continue;
    seen.add(envelope.id);
    envelopes.push(envelope);
  }
  return { envelopes, inbox: fromVault.inbox };
};

/** Apply the reviewed envelopes, then ack them so a refresh does not show them again. */
export const applyPendingExternalWrites = async (pending: PendingWrites): Promise<number> => {
  let applied = 0;
  for (const envelope of pending.envelopes) {
    const result = await applyWriteEnvelope(envelope);
    if (!result.skipped) applied++;
    await ackLocalApi(envelope.id);
    if (pending.inbox) await moveToApplied(pending.inbox, envelope.id);
  }
  return applied;
};
