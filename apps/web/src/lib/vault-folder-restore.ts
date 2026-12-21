import type { VaultDirHandle } from "@fiscode/db";

// Restoring from a vault folder (ADR 0001 § 8): the folder holds the latest full CSV in `exports/`
// (fiscode-full-backup-<date>.csv). Names carry an ISO date, so the newest sorts last.

const FULL_CSV = /^fiscode-full-backup-(\d{4}-\d{2}-\d{2})\.csv$/;

export type FolderCsv = { name: string; text: string };

/** The newest full CSV in the folder's `exports/`, or undefined when there is none. */
export const latestFolderCsv = async (root: VaultDirHandle): Promise<FolderCsv | undefined> => {
  let exports: VaultDirHandle;
  try {
    exports = await root.getDirectoryHandle("exports");
  } catch (err) {
    if (err instanceof DOMException && ["NotFoundError", "TypeMismatchError"].includes(err.name)) {
      return undefined;
    }
    throw err;
  }
  const names: string[] = [];
  for await (const [name, handle] of exports.entries()) {
    if (handle.kind === "file" && FULL_CSV.test(name)) names.push(name);
  }
  const name = names.sort().at(-1);
  if (name === undefined) return undefined;
  const file = await (await exports.getFileHandle(name)).getFile();
  return { name, text: await file.text() };
};

type PickerWindow = { showDirectoryPicker?: (o?: { mode: "read" }) => Promise<VaultDirHandle> };

/** Whether this browser can choose a folder (Chromium desktop). */
export const canChooseFolder = (w: object = window): boolean =>
  typeof (w as PickerWindow).showDirectoryPicker === "function";

/** Asks for a folder, read only. Rejects with an AbortError when the user cancels. */
export const chooseFolder = (w: object = window): Promise<VaultDirHandle> =>
  (w as PickerWindow).showDirectoryPicker!({ mode: "read" });
