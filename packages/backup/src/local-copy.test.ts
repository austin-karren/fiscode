import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { exampleBundle } from "@fiscode/csv";
import { __setVaultStoreForTests, importBundle, memoryDir, vaultStore } from "@fiscode/db";
import { __resetVaultMigrationStateForTests } from "@fiscode/db/vault";
import { setupTestDb, teardownTestDb } from "@fiscode/db/test";
import { createBackup, decryptBackup, readBackup, writeLocalCopy } from "./index.ts";

// Demo data only. The folder alone must rebuild the app.
const CREATED = "2026-11-21T12:00:00.000Z";
const PASS = "throwaway-test-passphrase";

let sqlite: Database.Database;
beforeEach(() => {
  sqlite = setupTestDb();
  __setVaultStoreForTests(vaultStore(memoryDir()));
});
afterEach(() => {
  __setVaultStoreForTests(undefined);
  __resetVaultMigrationStateForTests();
  teardownTestDb(sqlite);
});

describe("writeLocalCopy", () => {
  it("writes the full CSV into exports/, once, and rewrites nothing when it is unchanged", async () => {
    await importBundle(exampleBundle() as never, "import-restore");
    const first = await writeLocalCopy({ createdAt: CREATED });
    expect(first.csv).toBe("exports/fiscode-full-backup-2026-11-21.csv");
    expect(first.backup).toBeUndefined();
    expect(await writeLocalCopy({ createdAt: CREATED })).toEqual({
      csv: undefined,
      backup: undefined,
    });
  });

  it("also keeps an encrypted backup in backups/, which opens with the passphrase", async () => {
    await importBundle(exampleBundle() as never, "import-restore");
    const made = await createBackup({ createdAt: CREATED, passphrase: PASS, scryptWorkFactor: 10 });
    const out = await writeLocalCopy({ backup: made, createdAt: CREATED });
    expect(out.backup).toBe(`backups/${made.fileName}`);
    const { getVaultStore } = await import("@fiscode/db");
    const kept = await getVaultStore().read(out.backup!);
    expect(kept?.size).toBe(made.blob.size);
    const zip = await decryptBackup(new Uint8Array(await kept!.arrayBuffer()), PASS);
    expect((await readBackup(new Blob([zip as unknown as ArrayBuffer]))).ok).toBe(true);
  });
});
