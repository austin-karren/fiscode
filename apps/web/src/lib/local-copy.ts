import { writeLocalCopy } from "@fiscode/backup";
import { pickedFolderName, vaultPermissionState } from "@fiscode/db";

/**
 * At app start: when a vault folder is picked and its permission is granted, keep its latest full
 * CSV current (no prompt, no passphrase, so no encrypted backup). Never throws; a lapsed
 * permission or a busy vault just skips until next time.
 */
export const refreshLocalCopyOnBoot = async (): Promise<void> => {
  try {
    if (!pickedFolderName()) return;
    if ((await vaultPermissionState()) !== "granted") return;
    await writeLocalCopy();
  } catch (err) {
    console.warn("local copy", err);
  }
};
