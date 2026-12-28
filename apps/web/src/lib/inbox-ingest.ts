import {
  applyWriteEnvelope,
  isNotFound,
  parseWriteEnvelope,
  pickedFolderHandle,
  vaultPermissionState,
  type VaultDirHandle,
  type WriteEnvelope,
} from "@fiscode/db";

const PENDING = "/local-api/writes/pending";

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

const applyAll = async (envelopes: WriteEnvelope[]): Promise<number> => {
  let applied = 0;
  for (const envelope of envelopes) {
    const result = await applyWriteEnvelope(envelope);
    if (!result.skipped) applied++;
  }
  return applied;
};

/** Pending envelopes from the local write API, when this origin serves it. */
export const pendingFromLocalApi = async (): Promise<WriteEnvelope[]> => {
  try {
    const res = await fetch(PENDING, { cache: "no-store" });
    if (!res.ok) return [];
    const body = (await res.json()) as { writes?: unknown[] };
    return (body.writes ?? []).map((row) => parseWriteEnvelope(row));
  } catch {
    return [];
  }
};

const ackLocalApi = async (id: string): Promise<void> => {
  try {
    await fetch(`/local-api/writes/${encodeURIComponent(id)}/ack`, { method: "POST" });
  } catch {
    // Hosted fiscode.app has no local API; the vault folder path acks instead.
  }
};

/** Pending envelopes in the picked vault folder's `inbox/`. */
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
      envelopes.push(parseWriteEnvelope(await readJsonFile(inbox, name)));
    }
    return { envelopes, inbox };
  } catch (err) {
    if (isNotFound(err)) return { envelopes: [], inbox: undefined };
    throw err;
  }
};

const moveToApplied = async (inbox: VaultDirHandle, id: string): Promise<void> => {
  try {
    const applied = await inbox.getDirectoryHandle("applied", { create: true });
    const from = await inbox.getFileHandle(`${id}.json`);
    const text = await (await from.getFile()).text();
    const dest = await applied.getFileHandle(`${id}.json`, { create: true });
    const writable = await dest.createWritable();
    await writable.write(new Blob([text]));
    await writable.close();
    await inbox.removeEntry(`${id}.json`);
  } catch {
    // A missing file means another tab already applied it.
  }
};

/**
 * Merge queued external writes into the local DB. Safe to call on every load:
 * each envelope id is applied once.
 */
export const ingestExternalWrites = async (): Promise<number> => {
  const fromApi = await pendingFromLocalApi();
  const fromVault = await pendingFromVaultInbox();
  const seen = new Set<string>();
  const envelopes: WriteEnvelope[] = [];
  for (const envelope of [...fromApi, ...fromVault.envelopes]) {
    if (seen.has(envelope.id)) continue;
    seen.add(envelope.id);
    envelopes.push(envelope);
  }
  const applied = await applyAll(envelopes);
  for (const envelope of envelopes) {
    await ackLocalApi(envelope.id);
    if (fromVault.inbox) await moveToApplied(fromVault.inbox, envelope.id);
  }
  return applied;
};
