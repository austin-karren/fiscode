import {
  BackupBytesMissingError,
  BackupFileCorruptError,
  BackupManifestError,
  BackupNotAZipError,
  BackupPassphraseError,
  BackupTooNewError,
  BackupUnexpectedFileError,
  folderPathFits,
  freeFolderName,
  isoFromDate,
  MAX_VAULT_PATH,
  sameName,
  shortenFolderNames,
  VAULT_DOCUMENTS_DIR,
  VAULT_UNFILED_DIR,
  vaultPath,
  safeSegment,
  StorageQuotaError,
} from "@fiscode/core";
import { Decrypter, Encrypter } from "age-encryption";
import {
  CSV_SCHEMA_VERSION,
  exportBundle,
  exportFileName,
  planImport,
  readImportFile,
  type Bundle,
  type ImportFile,
  type ImportPlan,
} from "@fiscode/csv";
// Subpaths, not "@fiscode/db": its index loads boot.ts, which needs Vite (import.meta.glob), and
// the headless script runs under plain Bun.
import {
  assertVaultWritable,
  documentVaultPaths,
  folderDir,
  folderSegments,
  getVaultStore,
  pathContext,
  type FolderLike,
  MANIFEST_FILE,
  oldBytesPath,
  placeUnplacedDocuments,
  runTreeChange,
  sha256Hex,
  withVaultLock,
  type OldBytesFolder,
  type PlanBuilder,
  type VaultDirHandle,
  type VaultStore,
} from "@fiscode/db/vault";
import { buildBundle, importBundleQueries, linkedDates } from "@fiscode/db/repo";
import { getDb } from "@fiscode/db/client";
import { document, documentFolder } from "@fiscode/db/schema";
import { eq } from "drizzle-orm";
import { strToU8, strFromU8, unzipSync, zipSync, type Zippable } from "fflate";

// The full backup (contract: d-data drafts/contract-backup.md, with d-data's rulings), and Export
// vault (ADR 0001 § 9). Format 2 is the vault's own layout (§ 2), so unzipping a backup is a vault:
//   fiscode.json                        the vault manifest, formatVersion 2 (+ csv, app, counts)
//   exports/fiscode-full-backup-<date>.csv   the canonical CSV (full scope: deleted rows, history)
//   documents/…                         each live document at its vault_path, one copy per
//                                       document even when two share bytes (D12)
//   _fiscode/versions|trash/<ab>/<sha>  every other referenced sha, where the store keeps it
// The zip is deterministic: the same state and `createdAt` give the same bytes. Restore checks
// every file before writing anything. Format 1 (manifest.json, .versions) still restores.

/** Format 1's manifest name and format string. */
export const BACKUP_FORMAT = "fiscode-backup";
export const BACKUP_MANIFEST_V1 = "manifest.json";
/** Format 2's `fiscode.json` is a vault manifest (ADR § 2). */
export const VAULT_FORMAT = "fiscode-vault";
export const BACKUP_FORMAT_VERSION = 2;

/** One file in the zip, as both formats are read (format 2 is grouped by path). */
export type BackupManifestFile = {
  path: string;
  sha256: string;
  sizeBytes: number;
  /** Every document (any state) whose bytes these are. */
  documentIds: string[];
};

/** A backup's manifest as read, whichever format it was written in. */
export type BackupManifest = {
  format: typeof BACKUP_FORMAT | typeof VAULT_FORMAT;
  formatVersion: number;
  createdAt: string;
  app: { csvSchema: string; build: string };
  csv: { path: string; sha256: string; sizeBytes: number };
  documents: BackupManifestFile[];
  /**
   * Blobs a row or snapshot references that this device didn't have when the backup was made
   * (e.g. after a CSV-only restore). Listed so a restore knows they are expected to be absent.
   */
  missing: { sha256: string; documentIds: string[] }[];
  counts: BackupCounts;
};

export type BackupCounts = {
  rows: number;
  deletedRows: number;
  historyEntries: number;
  documents: number;
  /** Files in the zip besides the manifest and the CSV. */
  blobs: number;
};

/** Format 2's `fiscode.json`, as written. Keys are sorted so it diffs cleanly. */
export type VaultBackupManifest = {
  format: typeof VAULT_FORMAT;
  formatVersion: 2;
  writtenAt: string;
  app: { csvSchema: string; build: string };
  csv: { path: string; sha256: string; sizeBytes: number };
  /** Every live document with its bytes here: id → its vault path. */
  documents: Record<string, { path: string; sha256: string; sizeBytes: number }>;
  /** Every other referenced sha: `_fiscode/versions|trash/<ab>/<sha>`. */
  blobs: Record<string, { path: string; sizeBytes: number }>;
  /** Referenced shas this device didn't have. */
  missing: string[];
  counts: BackupCounts;
};

export type BackupProgress = {
  phase: "reading" | "zipping" | "encrypting" | "decrypting" | "checking" | "writing";
  done: number;
  total: number;
};
type ProgressFn = (p: BackupProgress) => void;

/**
 * `fiscode-backup-<YYYY-MM-DD>.zip.age`: an age-encrypted zip. The age CLI decrypts it to the
 * `.zip` (`age -d -o fiscode-backup-<date>.zip fiscode-backup-<date>.zip.age`).
 */
export const backupFileName = (date: string): string => `fiscode-backup-${date}.zip.age`;

// ─── Encryption (d-data / Austin: encrypted in v1) ─────────────────────────────────────────────
// The zip is encrypted with age (https://age-encryption.org/v1) to an scrypt passphrase
// recipient, using `age-encryption` (typage, by age's author). The deterministic zip is inside;
// the ciphertext differs every time (age's random file key and scrypt salt). The passphrase is
// never stored, logged or written: it is only passed to age.

/** age's scrypt work factor (log2 N): 18 is age's own default, about half a second. */
export const DEFAULT_SCRYPT_WORK_FACTOR = 18;
/** The shortest passphrase a backup accepts. */
export const MIN_PASSPHRASE_LENGTH = 12;

const AGE_HEADER = "age-encryption.org/v1\n";
/**
 * age-encryption's error when no passphrase or identity unwraps the file key: the only failure
 * that means "wrong passphrase". The library exports no typed error, so this matches its message
 * (0.3.1, pinned exactly). A test asserts it against the library: on an upgrade it fails first.
 */
export const AGE_NO_IDENTITY_MATCHED = /no identity matched any of the file's recipients/;

/** True when the bytes start with age v1's header (an encrypted backup). */
export const isAge = (bytes: Uint8Array): boolean =>
  bytes.length >= AGE_HEADER.length &&
  strFromU8(bytes.subarray(0, AGE_HEADER.length)) === AGE_HEADER;

/** The zip, encrypted to `passphrase` with age (scrypt). */
export const encryptBackup = async (
  zip: Uint8Array,
  passphrase: string,
  scryptWorkFactor: number = DEFAULT_SCRYPT_WORK_FACTOR,
): Promise<Uint8Array> => {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) throw new BackupPassphraseError("too-short");
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  e.setScryptWorkFactor(scryptWorkFactor);
  return e.encrypt(zip);
};

/**
 * The zip inside an age file. A plain zip (one already decrypted with the age CLI) comes back as
 * it is. Throws BackupPassphraseError when the passphrase is missing or doesn't open it.
 */
export const decryptBackup = async (
  bytes: Uint8Array,
  passphrase: string | undefined,
): Promise<Uint8Array> => {
  if (!isAge(bytes)) return bytes;
  if (!passphrase) throw new BackupPassphraseError("missing");
  const d = new Decrypter();
  d.addPassphrase(passphrase);
  try {
    return await d.decrypt(bytes);
  } catch (err) {
    // Only the header unwrap failing means the passphrase is wrong. Anything else (the header's
    // MAC, a payload chunk's authentication, a cut-short or malformed file) means the file is
    // damaged, and the passphrase may well be right.
    if (err instanceof Error && AGE_NO_IDENTITY_MATCHED.test(err.message)) {
      throw new BackupPassphraseError("wrong");
    }
    throw new BackupFileCorruptError();
  }
};

// A fixed modification time for every entry (local noon on the zip epoch, so no timezone or DST
// shift moves the DOS date), for byte-identical zips.
const ZIP_MTIME = new Date(1980, 0, 1, 12, 0, 0);

/** Bytes as a Blob part (fflate's arrays are plain ArrayBuffer-backed). */
const part = (bytes: Uint8Array): ArrayBuffer => bytes as unknown as ArrayBuffer;

const ROW_TABLES = [
  "entities",
  "spouses",
  "clients",
  "income",
  "timeEntries",
  "vehicles",
  "mileage",
  "homeOffice",
  "expenses",
  "retirementContributions",
  "w2Jobs",
  "estimatedPayments",
  "documentFolders",
  "documents",
  "documentLinks",
] as const satisfies readonly (keyof Bundle)[];

const countBundle = (b: Bundle) => {
  let rows = b.profile ? 1 : 0;
  let deletedRows = 0;
  for (const t of ROW_TABLES) {
    for (const r of b[t] as { deletedAt: string | null }[]) {
      if (r.deletedAt === null) rows++;
      else deletedRows++;
    }
  }
  return { rows, deletedRows, historyEntries: b.history.length };
};

const parse = (json: string | null): unknown => {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

/**
 * Every blob sha256 the bundle references, with the documents that reference it: document rows
 * (any state), document history snapshots (older versions), and import snapshots' documents.
 */
export const referencedBlobs = (bundle: Bundle): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  const add = (sha: unknown, docId: unknown) => {
    if (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha)) return;
    const ids = out.get(sha) ?? new Set<string>();
    if (typeof docId === "string") ids.add(docId);
    out.set(sha, ids);
  };
  for (const d of bundle.documents) add(d.sha256, d.id);
  for (const h of bundle.history) {
    if (h.entity === "document") {
      for (const snap of [parse(h.beforeJson), parse(h.afterJson)] as {
        sha256?: unknown;
        id?: unknown;
      }[]) {
        if (snap) add(snap.sha256, snap.id);
      }
    } else if (h.entity === "__import_snapshot") {
      for (const snap of [parse(h.beforeJson), parse(h.afterJson)] as { documents?: unknown }[]) {
        if (snap && Array.isArray(snap.documents)) {
          for (const d of snap.documents as { sha256?: unknown; id?: unknown }[])
            add(d.sha256, d.id);
        }
      }
    }
  }
  return out;
};

/** "name (2).pdf": the number before the extension. */
const numbered = (name: string, n: number): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
};

/**
 * Format 1's zip paths, kept to read and summarize format-1 backups (format 2 writes each
 * document at its vault_path instead).
 *
 * Every live document's human path (document id → `documents/<folder path>/<name>`), including
 * a document whose bytes the zip stores under another document's path. Unique ignoring case, and
 * never the path of a folder or of a `.versions` file, so the zip extracts with no file where a
 * directory goes (review #87 r1): a clash gets " (2)".
 */
export const humanPaths = (bundle: Bundle): Map<string, string> => {
  const folders = new Map(
    bundle.documentFolders.filter((f) => f.deletedAt === null).map((f) => [f.id, f]),
  );
  const folderPath = (id: string | null): string | undefined => {
    if (id === null) return "Unfiled";
    const parts: string[] = [];
    for (let at: string | null = id; at !== null;) {
      const f = folders.get(at);
      if (!f) return undefined; // a folder in the chain is gone: not a live place
      parts.unshift(safeSegment(f.name));
      at = f.parentId;
    }
    return parts.join("/");
  };
  const used = new Set<string>();
  // Directories first: every live folder's path, at every depth.
  for (const id of folders.keys()) {
    const dir = folderPath(id);
    if (dir !== undefined) used.add(`documents/${dir}`.toLowerCase());
  }
  for (const sha of referencedBlobs(bundle).keys()) {
    used.add(`documents/.versions/${sha}`.toLowerCase());
  }
  const out = new Map<string, string>();
  const live = bundle.documents
    .filter((d) => d.deletedAt === null)
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const d of live) {
    const dir = folderPath(d.folderId);
    if (dir === undefined) continue;
    const name = safeSegment(d.name);
    let path = `documents/${dir}/${name}`;
    for (let n = 2; used.has(path.toLowerCase()); n++)
      path = `documents/${dir}/${numbered(name, n)}`;
    used.add(path.toLowerCase());
    out.set(d.id, path);
  }
  return out;
};

/** Code-unit order, so sorting never depends on the locale. */
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byPath = (a: { path: string }, b: { path: string }) => byString(a.path, b.path);

const byKey = <V>(entries: [string, V][]): Record<string, V> =>
  Object.fromEntries(entries.toSorted(([a], [b]) => byString(a, b)));

/** Which `_fiscode/` folder an old-bytes path is in (readBackup checked it is one of them). */
const oldBytesFolder = (path: string): OldBytesFolder =>
  path.startsWith("_fiscode/trash/") ? "trash" : "versions";

const readVerified = async (
  read: () => Promise<Blob | undefined>,
  sha: string,
): Promise<Uint8Array | undefined> => {
  const blob = await read();
  if (!blob) return undefined;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return (await sha256Hex(new Blob([part(bytes)]))) === sha ? bytes : undefined;
};

/** What a backup zip and an exported vault hold: the files by path, and the manifest. */
export type VaultContents = {
  vault: VaultBackupManifest;
  manifest: BackupManifest;
  /** Every file in write order: fiscode.json, the CSV, then the rest by path. */
  entries: [path: string, bytes: Uint8Array][];
  date: string;
};

/**
 * The vault layout of `bundle` (the whole state: deleted rows and history), with bytes from
 * `store`. `paths` is each document's vault_path (sqlite's, not in the bundle: ADR § 8).
 * - a live document whose file holds its bytes is written at its path;
 * - every referenced sha the store keeps under `_fiscode/` is written where it is
 *   (resolveOldBytes), so a restore gives the same `(path, sha256)` pairs;
 * - a referenced sha that is only in the legacy by-sha store (D9), or a live document whose
 *   file isn't at its path, goes to `_fiscode/` (trash for a deleted document's bytes, else
 *   versions), so a restore has it and the boot backstop places it;
 * - the rest is listed as missing.
 */
export const buildVaultContents = async (
  bundle: Bundle,
  store: Pick<VaultStore, "get" | "read" | "resolveOldBytes">,
  options: {
    createdAt: string;
    build?: string;
    /** The date in the file names (YYYY-MM-DD). Default: `createdAt`'s LOCAL date. */
    date?: string;
    paths: ReadonlyMap<string, string>;
    onProgress?: ProgressFn;
    signal?: AbortSignal;
  },
): Promise<VaultContents> => {
  const date = options.date ?? isoFromDate(new Date(options.createdAt));
  const csvBytes = strToU8(exportBundle(bundle, { scope: "full" }));
  const csvPath = `exports/${exportFileName({ scope: "full" }, date)}`;
  const refs = referencedBlobs(bundle);
  const live = bundle.documents
    .filter((d) => d.deletedAt === null)
    .toSorted((a, b) => byString(a.id, b.id));
  const deletedShas = new Set(
    bundle.documents.filter((d) => d.deletedAt !== null).map((d) => d.sha256),
  );
  const shas = [...refs.keys()].toSorted();
  const total = live.length + shas.length;
  let done = 0;
  const step = () => options.onProgress?.({ phase: "zipping", done: done++, total });

  const files = new Map<string, Uint8Array>();
  const documents: [string, VaultBackupManifest["documents"][string]][] = [];
  const placed = new Map<string, Uint8Array>();
  for (const d of live) {
    options.signal?.throwIfAborted();
    step();
    const path = options.paths.get(d.id);
    const bytes = path ? await readVerified(() => store.read(path), d.sha256) : undefined;
    if (!path || !bytes) continue;
    files.set(path, bytes);
    placed.set(d.sha256, bytes);
    documents.push([d.id, { path, sha256: d.sha256, sizeBytes: bytes.length }]);
  }
  const placedIds = new Set(documents.map(([id]) => id));
  const blobs: [string, VaultBackupManifest["blobs"][string]][] = [];
  const missing: string[] = [];
  for (const sha of shas) {
    options.signal?.throwIfAborted();
    step();
    const old = await store.resolveOldBytes(sha);
    const oldBytes = old ? await readVerified(async () => old.bytes, sha) : undefined;
    if (old && oldBytes) {
      files.set(old.path, oldBytes);
      blobs.push([sha, { path: old.path, sizeBytes: oldBytes.length }]);
      continue;
    }
    // Live documents whose files hold this sha cover it, unless one of them isn't placed.
    const unplaced = [...refs.get(sha)!].some(
      (id) => !placedIds.has(id) && live.some((d) => d.id === id),
    );
    if (placed.has(sha) && !unplaced) continue;
    const bytes = placed.get(sha) ?? (await readVerified(() => store.get(sha), sha));
    if (!bytes) {
      if (!placed.has(sha)) missing.push(sha);
      continue;
    }
    const folder: OldBytesFolder =
      deletedShas.has(sha) && !live.some((d) => d.sha256 === sha) ? "trash" : "versions";
    const path = oldBytesPath(folder, sha);
    files.set(path, bytes);
    blobs.push([sha, { path, sizeBytes: bytes.length }]);
  }
  options.onProgress?.({ phase: "zipping", done: total, total });

  const vault: VaultBackupManifest = {
    format: VAULT_FORMAT,
    formatVersion: 2,
    writtenAt: options.createdAt,
    app: { csvSchema: CSV_SCHEMA_VERSION, build: options.build ?? "dev" },
    csv: {
      path: csvPath,
      sha256: await sha256Hex(new Blob([part(csvBytes)])),
      sizeBytes: csvBytes.length,
    },
    documents: byKey(documents),
    blobs: byKey(blobs),
    missing,
    counts: {
      ...countBundle(bundle),
      documents: bundle.documents.length,
      blobs: files.size,
    },
  };
  const entries: VaultContents["entries"] = [
    [MANIFEST_FILE, strToU8(`${JSON.stringify(vault, null, 2)}\n`)],
    [csvPath, csvBytes],
    ...[...files].toSorted(([a], [b]) => byString(a, b)),
  ];
  return { vault, manifest: asManifest(vault, refs), entries, date };
};

/** Format 2's `fiscode.json` in the shape both formats are read in. */
const asManifest = (
  vault: VaultBackupManifest,
  refs: ReadonlyMap<string, ReadonlySet<string>>,
): BackupManifest => {
  const files: BackupManifestFile[] = [
    ...Object.entries(vault.documents).map(([id, d]) => ({ ...d, documentIds: [id] })),
    ...Object.entries(vault.blobs).map(([sha, b]) => ({
      path: b.path,
      sha256: sha,
      sizeBytes: b.sizeBytes,
      documentIds: [...(refs.get(sha) ?? [])].toSorted(),
    })),
  ].toSorted(byPath);
  return {
    format: VAULT_FORMAT,
    formatVersion: vault.formatVersion,
    createdAt: vault.writtenAt,
    app: vault.app,
    csv: vault.csv,
    documents: files,
    missing: vault.missing.map((sha) => ({
      sha256: sha,
      documentIds: [...(refs.get(sha) ?? [])].toSorted(),
    })),
    counts: vault.counts,
  };
};

const zipEntries = (entries: VaultContents["entries"]): Uint8Array => {
  // Entry order is the object's key order. Text is compressed; documents are stored as they are.
  const zip: Zippable = {};
  for (const [path, bytes] of entries) {
    const text = path === MANIFEST_FILE || path.endsWith(".csv");
    zip[path] = [bytes, { level: text ? 6 : 0, mtime: ZIP_MTIME }];
  }
  return zipSync(zip);
};

/**
 * The backup zip (format 2) for `bundle` with bytes from `store`. Pure apart from reading the
 * store: the app and the headless script both use it.
 */
export const buildBackupZip = async (
  bundle: Bundle,
  store: Pick<VaultStore, "get" | "read" | "resolveOldBytes">,
  options: {
    createdAt: string;
    build?: string;
    /**
     * The date in the file names (YYYY-MM-DD). Default: `createdAt`'s LOCAL date, as the CSV
     * export names its file (`todayIso`). check-roundtrip passes the original backup's date, so
     * a rebuild in another timezone gives the same zip.
     */
    date?: string;
    /** Each document's vault_path (`documentVaultPaths()`). */
    paths: ReadonlyMap<string, string>;
    onProgress?: ProgressFn;
  },
): Promise<{
  bytes: Uint8Array;
  manifest: BackupManifest;
  fileName: string;
  csv: { path: string; bytes: Uint8Array };
}> => {
  const contents = await buildVaultContents(bundle, store, options);
  return {
    bytes: zipEntries(contents.entries),
    manifest: contents.manifest,
    fileName: backupFileName(contents.date),
    csv: { path: contents.vault.csv.path, bytes: contents.entries[1]![1] },
  };
};

/** "Back up everything": the whole state of this app as one zip. */
export const createBackup = async (options: {
  /** Encrypts the backup (age, scrypt). Never stored or logged. At least 12 characters. */
  passphrase: string;
  createdAt?: string;
  build?: string;
  /** age's scrypt work factor; tests lower it. */
  scryptWorkFactor?: number;
  onProgress?: ProgressFn;
}): Promise<{ blob: Blob; fileName: string; manifest: BackupManifest }> => {
  // Backup and restore wait until the vault migration is done (ADR § 10).
  assertVaultWritable();
  if (options.passphrase.length < MIN_PASSPHRASE_LENGTH)
    throw new BackupPassphraseError("too-short");
  // Under the vault lock, so no tree change lands between reading the rows and the files.
  const { bytes, manifest, fileName } = await withVaultLock(async () => {
    options.onProgress?.({ phase: "reading", done: 0, total: 1 });
    const bundle = await buildBundle({ includeDeleted: true, includeHistory: true });
    const paths = await documentVaultPaths();
    options.onProgress?.({ phase: "reading", done: 1, total: 1 });
    const store = getVaultStore();
    const built = await buildBackupZip(bundle, store, {
      createdAt: options.createdAt ?? new Date().toISOString(),
      build: options.build,
      paths,
      onProgress: options.onProgress,
    });
    // D8: the latest CSV in the vault's exports/ on every backup, so the vault restores without
    // the app.
    await store.write(built.csv.path, new Blob([part(built.csv.bytes)], { type: "text/csv" }));
    return built;
  });
  options.onProgress?.({ phase: "encrypting", done: 0, total: 1 });
  const encrypted = await encryptBackup(bytes, options.passphrase, options.scryptWorkFactor);
  options.onProgress?.({ phase: "encrypting", done: 1, total: 1 });
  return {
    blob: new Blob([part(encrypted)], { type: "application/octet-stream" }),
    fileName,
    manifest,
  };
};

/** The vault folder's backups/ path for an encrypted backup. */
export const folderBackupPath = (fileName: string): string => `backups/${fileName}`;

/**
 * A local copy for the vault folder (deliverable: the folder alone can rebuild the app). Writes
 * the full CSV to `exports/fiscode-full-backup-<date>.csv` (skipped when that file already holds
 * these bytes), and, when a backup is given, the encrypted file to `backups/`. The vault lock is
 * held, so the rows are consistent. The passphrase is not an input here: encrypt first with
 * `createBackup` and pass its blob. Returns what was written.
 */
export const writeLocalCopy = async (
  options: { backup?: { blob: Blob; fileName: string }; createdAt?: string } = {},
): Promise<{ csv: string | undefined; backup: string | undefined }> => {
  assertVaultWritable();
  return withVaultLock(async () => {
    const store = getVaultStore();
    const bundle = await buildBundle({ includeDeleted: true, includeHistory: true });
    const date = isoFromDate(new Date(options.createdAt ?? new Date().toISOString()));
    const path = `exports/${exportFileName({ scope: "full" }, date)}`;
    const bytes = strToU8(exportBundle(bundle, { scope: "full" }));
    const blob = new Blob([part(bytes)], { type: "text/csv" });
    const current = await store.read(path);
    const same = current !== undefined && (await sha256Hex(current)) === (await sha256Hex(blob));
    if (!same) await store.write(path, blob);
    let backup: string | undefined;
    if (options.backup) {
      backup = folderBackupPath(options.backup.fileName);
      await store.write(backup, options.backup.blob);
    }
    return { csv: same ? undefined : path, backup };
  });
};

export type BackupFile =
  | {
      ok: true;
      manifest: BackupManifest;
      bundle: Bundle;
      /** The CSV as read (the import's view of it). */
      file: Extract<ImportFile, { ok: true }>;
      /** The bytes to write, by sha256. */
      blobs: Map<string, Uint8Array>;
      /**
       * Format 2: where each file goes (document id → vault path; sha → `_fiscode/` path).
       * Undefined for format 1, whose live files are placed by the boot backstop's rules.
       */
      vault?: {
        documents: Map<string, { path: string; sha256: string }>;
        blobs: Map<string, string>;
      };
      documents: { files: number; bytes: number };
      /**
       * Files the backup lists as missing (the device that made it didn't have them), with the
       * names of the documents that use them, for the dialog. Their rows restore without bytes.
       */
      missing: { sha256: string; documentIds: string[]; names: string[] }[];
    }
  | Extract<ImportFile, { ok: false }>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isFileEntry = (v: unknown): boolean =>
  isRecord(v) &&
  typeof v.path === "string" &&
  typeof v.sha256 === "string" &&
  typeof v.sizeBytes === "number" &&
  Array.isArray(v.documentIds);
const isSha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isSize = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

const bad = (reason: string): never => {
  throw new BackupManifestError(reason);
};

/** The fields both formats share: version, time, app, CSV. */
const checkCommon = (raw: Record<string, unknown>, time: "createdAt" | "writtenAt") => {
  const v = raw.formatVersion;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
    bad("its format version isn't a whole number of 1 or more");
  }
  if ((v as number) > BACKUP_FORMAT_VERSION) throw new BackupTooNewError(v as number);
  if (typeof raw[time] !== "string") bad("it has no creation time");
  const csv = raw.csv;
  if (
    !isRecord(csv) ||
    typeof csv.path !== "string" ||
    typeof csv.sha256 !== "string" ||
    typeof csv.sizeBytes !== "number"
  ) {
    bad("it doesn't say which file is the CSV");
  }
  if (!isRecord(raw.app)) bad("it doesn't say which app made it");
};

/** Format 1's manifest.json, or a BackupManifestError saying what is wrong with it. */
const validManifestV1 = (raw: unknown): BackupManifest => {
  if (!isRecord(raw)) return bad("manifest.json isn't an object");
  if (raw.format !== BACKUP_FORMAT) bad("manifest.json isn't a fiscode backup's");
  checkCommon(raw, "createdAt");
  if (!Array.isArray(raw.documents) || !raw.documents.every(isFileEntry)) {
    bad("its list of files is damaged");
  }
  const files = raw.documents as BackupManifestFile[];
  const paths = new Set<string>();
  const shas = new Set<string>();
  for (const f of files) {
    if (paths.has(f.path)) bad(`it lists "${f.path}" twice`);
    if (shas.has(f.sha256)) bad(`it lists the same file twice (${f.sha256.slice(0, 12)})`);
    paths.add(f.path);
    shas.add(f.sha256);
  }
  const missing = raw.missing ?? [];
  if (
    !Array.isArray(missing) ||
    !missing.every(
      (m) => isRecord(m) && typeof m.sha256 === "string" && Array.isArray(m.documentIds),
    )
  ) {
    bad("its list of missing files is damaged");
  }
  for (const m of missing as { sha256: string }[]) {
    if (shas.has(m.sha256)) {
      bad(`it lists a file as both missing and in the backup (${m.sha256.slice(0, 12)})`);
    }
  }
  const counts = raw.counts;
  if (!isRecord(counts) || counts.blobs !== (raw.documents as unknown[]).length) {
    bad("its file count doesn't match its list of files");
  }
  return { ...(raw as BackupManifest), missing: missing as BackupManifest["missing"] };
};

/** A relative path with no empty, "." or ".." part: nothing a restore writes can leave the vault. */
const isSafePath = (path: string): boolean =>
  !path.includes("\\") && !path.split("/").some((s) => s === "" || s === "." || s === "..");

/** Format 2's fiscode.json, or a BackupManifestError saying what is wrong with it. */
const validManifestV2 = (raw: unknown): VaultBackupManifest => {
  if (!isRecord(raw)) return bad("fiscode.json isn't an object");
  if (raw.format !== VAULT_FORMAT) bad("fiscode.json isn't a fiscode vault's");
  checkCommon(raw, "writtenAt");
  if ((raw.formatVersion as number) < 2) bad("fiscode.json has no backup in it (format 1)");
  const csv = raw.csv as { path: string };
  if (!isSafePath(csv.path) || !/^exports\/[^/]+\.csv$/.test(csv.path)) {
    bad(`its CSV isn't in exports/ ("${csv.path}")`);
  }
  if (!isRecord(raw.documents) || !isRecord(raw.blobs)) bad("its list of files is damaged");
  const paths = new Set<string>([MANIFEST_FILE.toLowerCase(), csv.path.toLowerCase()]);
  const claim = (path: string) => {
    if (paths.has(path.toLowerCase())) bad(`it lists "${path}" twice`);
    paths.add(path.toLowerCase());
  };
  for (const d of Object.values(raw.documents as Record<string, unknown>)) {
    if (!isRecord(d) || typeof d.path !== "string" || !isSha(d.sha256) || !isSize(d.sizeBytes)) {
      bad("its list of files is damaged");
    }
    const path = (d as { path: string }).path;
    if (!isSafePath(path) || !path.startsWith("documents/")) {
      bad(`it puts a document outside documents/ ("${path}")`);
    }
    claim(path);
  }
  const blobShas = new Set<string>();
  for (const [sha, b] of Object.entries(raw.blobs as Record<string, unknown>)) {
    if (!isSha(sha) || !isRecord(b) || typeof b.path !== "string" || !isSize(b.sizeBytes)) {
      bad("its list of files is damaged");
    }
    const path = (b as { path: string }).path;
    if (path !== oldBytesPath("versions", sha) && path !== oldBytesPath("trash", sha)) {
      bad(`it keeps an older file at the wrong place ("${path}")`);
    }
    claim(path);
    blobShas.add(sha);
  }
  if (!Array.isArray(raw.missing) || !raw.missing.every(isSha)) {
    bad("its list of missing files is damaged");
  }
  const docShas = new Set(
    Object.values(raw.documents as Record<string, { sha256: string }>).map((d) => d.sha256),
  );
  for (const sha of raw.missing as string[]) {
    if (blobShas.has(sha) || docShas.has(sha)) {
      bad(`it lists a file as both missing and in the backup (${sha.slice(0, 12)})`);
    }
  }
  const counts = raw.counts;
  if (!isRecord(counts) || counts.blobs !== paths.size - 2) {
    bad("its file count doesn't match its list of files");
  }
  return raw as VaultBackupManifest;
};

/**
 * Read and check a backup (format 2, or format 1), or an exported vault's zip. Throws a
 * BackupError when it isn't a backup, is from a newer app, has a damaged manifest or file, a file
 * the manifest doesn't list, or lacks bytes it doesn't declare missing. A CSV the importer refuses
 * comes back as `ok: false`, as for an import. Writes nothing.
 */
export const readBackup = async (
  file: Blob,
  options: { passphrase?: string; onProgress?: ProgressFn } = {},
): Promise<BackupFile> => {
  options.onProgress?.({ phase: "decrypting", done: 0, total: 1 });
  const raw = await decryptBackup(new Uint8Array(await file.arrayBuffer()), options.passphrase);
  options.onProgress?.({ phase: "decrypting", done: 1, total: 1 });
  if (raw.length < 4 || raw[0] !== 0x50 || raw[1] !== 0x4b) throw new BackupNotAZipError();
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(raw);
  } catch {
    throw new BackupNotAZipError();
  }
  const name = entries[MANIFEST_FILE] ? MANIFEST_FILE : BACKUP_MANIFEST_V1;
  const manifestBytes = entries[name];
  if (!manifestBytes) throw new BackupManifestError("it has no fiscode.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(manifestBytes));
  } catch {
    throw new BackupManifestError(`${name} isn't valid JSON`);
  }
  // Format 2's checks need the CSV's references, so they finish below.
  const v2 = name === MANIFEST_FILE ? validManifestV2(parsed) : undefined;
  const v1 = v2 ? undefined : validManifestV1(parsed);

  // What each format stores, as (path, sha256, size).
  const stored: { path: string; sha256: string; sizeBytes: number }[] = v2
    ? [
        ...Object.values(v2.documents),
        ...Object.entries(v2.blobs).map(([sha256, b]) => ({ ...b, sha256 })),
      ]
    : v1!.documents;
  const csv = (v2 ?? v1)!.csv;

  // Every file in the zip is one the manifest lists (directory entries aside).
  const listed = new Set([name, csv.path, ...stored.map((d) => d.path)]);
  for (const path of Object.keys(entries)) {
    if (!path.endsWith("/") && !listed.has(path)) throw new BackupUnexpectedFileError(path);
  }

  const check = async (path: string, sha: string, size: number): Promise<Uint8Array> => {
    const bytes = entries[path];
    if (!bytes || bytes.length !== size || (await sha256Hex(new Blob([part(bytes)]))) !== sha) {
      throw new BackupFileCorruptError(path);
    }
    return bytes;
  };
  const total = 1 + stored.length;
  options.onProgress?.({ phase: "checking", done: 0, total });
  const csvBytes = await check(csv.path, csv.sha256, csv.sizeBytes);
  const blobs = new Map<string, Uint8Array>();
  let done = 1;
  for (const d of stored.toSorted(byPath)) {
    options.onProgress?.({ phase: "checking", done: done++, total });
    blobs.set(d.sha256, await check(d.path, d.sha256, d.sizeBytes));
  }
  options.onProgress?.({ phase: "checking", done: total, total });

  const read = readImportFile(strFromU8(csvBytes));
  if (!read.ok) return read;
  const refs = referencedBlobs(read.bundle);
  if (v2) {
    // Each placed document is a live document of the data, with the data's bytes.
    const rows = new Map(read.bundle.documents.map((d) => [d.id, d]));
    for (const [id, d] of Object.entries(v2.documents)) {
      const row = rows.get(id);
      if (!row || row.deletedAt !== null || row.sha256 !== d.sha256) {
        bad(`it places a file for a document the data doesn't have ("${d.path}")`);
      }
    }
  }
  const manifest = v2 ? asManifest(v2, refs) : v1!;
  // Every blob the data references (rows, document history, import snapshots) is in the zip or
  // declared missing (review #85 r1).
  const declared = new Set(manifest.missing.map((m) => m.sha256));
  const names = new Map(read.bundle.documents.map((d) => [d.id, d.name]));
  for (const [sha, ids] of refs) {
    if (blobs.has(sha) || declared.has(sha)) continue;
    const docName = [...ids].map((id) => names.get(id)).find(Boolean);
    throw new BackupBytesMissingError(docName ?? `an older version (${sha.slice(0, 12)})`);
  }
  return {
    ok: true,
    manifest,
    bundle: read.bundle,
    file: read,
    blobs,
    vault: v2 && {
      documents: new Map(
        Object.entries(v2.documents).map(([id, d]) => [id, { path: d.path, sha256: d.sha256 }]),
      ),
      blobs: new Map(Object.entries(v2.blobs).map(([sha, b]) => [sha, b.path])),
    },
    documents: {
      files: stored.length,
      bytes: stored.reduce((s, d) => s + d.sizeBytes, 0),
    },
    missing: manifest.missing.map((m) => ({
      ...m,
      names: [...new Set(m.documentIds.map((id) => names.get(id)).filter((n): n is string => !!n))],
    })),
  };
};

/** What restoring would do here: the CSV Restore plan, plus the files. For the confirm dialog. */
export const planBackupRestore = (
  file: Extract<BackupFile, { ok: true }>,
  existing: Bundle,
): ImportPlan & { documents: { files: number; bytes: number } } => ({
  ...planImport(existing, file.bundle, "restore", file.file),
  documents: file.documents,
});

/** A document path a restore shortened to fit the vault (§ 3.8), for the result line in PR 11. */
export type RestoreShortened = { documentId: string; from: string; to: string };

/** A folder a restore renamed so its row matches its shortened disk name (§ 3.8, P1). */
export type RestoreFolderShortened = { folderId: string; from: string; to: string };

/** What a restore did that the user should see: the paths it shortened to fit (§ 3.8). */
export type RestoreResult = {
  shortened: RestoreShortened[];
  foldersShortened: RestoreFolderShortened[];
};

/**
 * The never-refuse fallback for a restore (§ 3.8): each manifest path whose folder part fails
 * `folderPathFits` gets its folder names shortened in one pass (`shortenFolderNames`, then the
 * § 4 " (n)" rule among its new siblings), and a file name still too long has its title shortened
 * by `vaultPath`. Paths that fit are kept as they are, so a restore stays 1:1 where it can.
 * Deepest folders first, so a folder shared by several paths gets one disk name. Each shortened
 * level that is one of `folders` (the backup's rows) is renamed to its new disk name, so the
 * row and the disk agree and a later change doesn't recompute the long path.
 */
export const fitRestorePaths = (
  documents: ReadonlyMap<string, { path: string }>,
  folders: readonly FolderLike[] = [],
): {
  paths: Map<string, string>;
  shortened: RestoreShortened[];
  foldersShortened: RestoreFolderShortened[];
} => {
  const live = folders.filter((f) => f.deletedAt === null);
  const ctx = pathContext(live);
  const folderAt = new Map<string, FolderLike>();
  for (const f of live) {
    const segs = folderSegments(f.id, ctx.folders, ctx.disk);
    if (segs) folderAt.set(folderDir(segs), f);
  }
  const foldersShortened: RestoreFolderShortened[] = [];
  const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
  const entries = [...documents].toSorted(
    ([a, x], [b, y]) => byString(x.path, y.path) || byString(a, b),
  );
  // Every folder's new disk path, by its manifest path; and each new folder's children's names.
  const dirMap = new Map<string, string>([[VAULT_DOCUMENTS_DIR, VAULT_DOCUMENTS_DIR]]);
  const children = new Map<string, string[]>();
  const childOf = (parent: string, name: string) => {
    const list = children.get(parent) ?? [];
    if (!list.includes(name)) list.push(name);
    children.set(parent, list);
  };
  // Empty folders too: an over-budget one is shortened even with no file in it.
  const dirs = [...new Set([...entries.map(([, d]) => dirOf(d.path)), ...folderAt.keys()])];
  for (const dir of dirs) {
    const segs = dir.split("/");
    for (let i = 1; i < segs.length; i++) childOf(segs.slice(0, i).join("/"), segs[i]!);
  }
  for (const dir of dirs.toSorted(
    (a, b) => b.split("/").length - a.split("/").length || byString(a, b),
  )) {
    if (dirMap.has(dir)) continue;
    const segs = dir.split("/").slice(1);
    const fitted = folderPathFits(dir).fits ? segs : shortenFolderNames(segs).names;
    let parentOld = VAULT_DOCUMENTS_DIR;
    for (let i = 0; i < segs.length; i++) {
      const old = `${parentOld}/${segs[i]}`;
      let next = dirMap.get(old);
      if (next === undefined) {
        const parentNew = dirMap.get(parentOld)!;
        let name = segs[i]!;
        if (fitted[i] !== segs[i]) {
          const siblings = (children.get(parentNew) ?? []).filter((n) => n !== segs[i]);
          name = freeFolderName(fitted[i]!, siblings);
          childOf(parentNew, name);
          const row = folderAt.get(old);
          if (row) foldersShortened.push({ folderId: row.id, from: row.name, to: name });
        }
        next = `${parentNew}/${name}`;
        dirMap.set(old, next);
        if (parentNew !== parentOld) childOf(parentNew, name);
      }
      parentOld = old;
    }
  }
  const paths = new Map<string, string>();
  const shortened: RestoreShortened[] = [];
  const taken: string[] = [];
  for (const [id, { path }] of entries) {
    const dir = dirMap.get(dirOf(path))!;
    let to = `${dir}/${path.slice(path.lastIndexOf("/") + 1)}`;
    if (to.length > MAX_VAULT_PATH || taken.some((t) => sameName(t, to))) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const date = /^(\d{4}-\d{2}-\d{2}) /.exec(stem)?.[1] ?? null;
      const segs = dir.split("/").slice(1);
      const unfiled = segs.length === 1 && segs[0] === VAULT_UNFILED_DIR;
      const fit = vaultPath(
        {
          folders: unfiled ? null : segs,
          date,
          title: date ? stem.slice(date.length + 1) : stem,
          ext: dot > 0 ? name.slice(dot + 1) : "bin",
        },
        taken,
      );
      to = `${dir}/${fit.path.slice(fit.path.lastIndexOf("/") + 1)}`;
    }
    taken.push(to);
    paths.set(id, to);
    if (to !== path) shortened.push({ documentId: id, from: path, to });
  }
  return { paths, shortened, foldersShortened };
};

/**
 * The file half of a restore, as one plan (ADR § 6): `_fiscode/` files first (the copy rule),
 * then each document at its manifest path (bytes already at a path are kept in trash first), then
 * this device's live files the backup doesn't have are kept in trash and removed. A crash rolls
 * the plan back, or forward once the rows committed.
 */
const planRestoreFiles = async (
  plan: PlanBuilder,
  store: VaultStore,
  file: Extract<BackupFile, { ok: true }>,
  paths: ReadonlyMap<string, string>,
  step: () => void,
) => {
  const bytesOf = (sha: string) => new Blob([part(file.blobs.get(sha)!)]);
  for (const [sha, path] of file.vault?.blobs ?? []) {
    step();
    if (await store.resolveOldBytes(sha)) continue;
    await plan.keep(oldBytesFolder(path), await plan.stage(bytesOf(sha)), sha);
  }
  const targets = new Set<string>();
  const docs = [...(file.vault?.documents ?? [])].map(([id, d]) => ({
    path: paths.get(id)!,
    sha256: d.sha256,
  }));
  for (const { path, sha256 } of docs.toSorted(byPath)) {
    step();
    targets.add(path);
    if (await store.holds(path, sha256)) continue;
    const there = await store.read(path);
    const from = await plan.stage(bytesOf(sha256));
    if (!there) {
      plan.ops.push({ op: "copy", from, to: path, sha256 });
      continue;
    }
    const replaces = await sha256Hex(there);
    await plan.keep("trash", path, replaces);
    plan.ops.push({ op: "copy", from, to: path, sha256, replaces });
  }
  const current = await getDb()
    .select({
      sha256: document.sha256,
      vaultPath: document.vaultPath,
      deletedAt: document.deletedAt,
    })
    .from(document);
  for (const c of current) {
    if (c.deletedAt !== null || !c.vaultPath || targets.has(c.vaultPath)) continue;
    // Kept by the bytes that are there: an outside edit's, when they don't match the row.
    const there = await store.read(c.vaultPath).catch(() => undefined);
    if (!there) continue;
    const held = await sha256Hex(there);
    targets.add(c.vaultPath);
    await plan.keep("trash", c.vaultPath, held);
    plan.ops.push({ op: "remove", from: c.vaultPath, sha256: held });
  }
};

/**
 * "Restore from backup" into the vault in use (OPFS in the app; the profile directory headless).
 * The caller confirms first when there is data here. Replaces every row (one backup-restore
 * snapshot in History) and makes the tree the backup's, in one journaled tree change:
 * - format 2: every file to its manifest path, and each row's vault_path from the manifest, so
 *   the restored vault has the backup's `(path, sha256)` pairs, except a path over the § 3.8
 *   budget, which is shortened (never refused) and listed in the result for PR 11's report;
 * - format 1: the bytes into the by-sha store first (outside the plan: a crash leaves only extra
 *   by-sha bytes), then the boot backstop's placement (§ 10 step 5).
 * Throws VaultMigratingError while the migration runs and VaultBusyError when another tab holds
 * the vault. The placement after the tree change takes the lock again: a crash between the two
 * leaves format-1 rows unplaced until the next boot's backstop places them.
 */
export const restoreBackup = async (
  file: Extract<BackupFile, { ok: true }>,
  options: { onProgress?: ProgressFn } = {},
): Promise<RestoreResult> => {
  assertVaultWritable();
  const store = getVaultStore();
  const total = (file.vault ? file.documents.files : file.blobs.size) + 1;
  let done = 0;
  const step = () => options.onProgress?.({ phase: "writing", done: done++, total });
  if (!file.vault) {
    for (const [sha, bytes] of file.blobs) {
      step();
      await store.put(sha, new Blob([part(bytes)]));
    }
  }
  const fitted = fitRestorePaths(
    file.vault?.documents ?? new Map(),
    file.vault ? (file.bundle.documentFolders as FolderLike[]) : [],
  );
  await runTreeChange(async (plan) => {
    // Its own reason in History (not a CSV import's "import-restore"), with the backup's time.
    const queries = await importBundleQueries(file.bundle as never, "backup-restore", {
      backup: { createdAt: file.manifest.createdAt },
    });
    await planRestoreFiles(plan, store, file, fitted.paths, step);
    for (const f of fitted.foldersShortened) {
      queries.push(
        getDb().update(documentFolder).set({ name: f.to }).where(eq(documentFolder.id, f.folderId)),
      );
    }
    for (const [id, path] of fitted.paths) {
      queries.push(getDb().update(document).set({ vaultPath: path }).where(eq(document.id, id)));
    }
    return { queries, result: undefined };
  });
  // Format 1's rows, and any format-2 document backed up without a vault path, are placed now
  // by the boot backstop's rules (§ 10 step 5), not on the next reload.
  await withVaultLock(() => placeUnplacedDocuments(store, linkedDates), { wait: true });
  options.onProgress?.({ phase: "writing", done: total, total });
  return { shortened: fitted.shortened, foldersShortened: fitted.foldersShortened };
};

// ─── Export vault (ADR § 9, for d-ux's PR 12) ────────────────────────────────────────────────

/** Export vault's progress: reading the rows, reading the files, then zipping or writing them. */
export type ExportVaultProgress = {
  phase: "reading" | "collecting" | "zipping" | "writing";
  done: number;
  total: number;
};

/** Where Export vault goes: a zip to download, or a folder the user picked. */
export type ExportVaultTarget = { kind: "zip" } | { kind: "folder"; dir: VaultDirHandle };

export type ExportVaultResult =
  | { kind: "zip"; blob: Blob; fileName: string; manifest: BackupManifest }
  | { kind: "folder"; files: number; manifest: BackupManifest };

/** `fiscode-vault-<YYYY-MM-DD>.zip`. */
export const exportVaultFileName = (date: string): string => `fiscode-vault-${date}.zip`;

const writeInto = async (root: VaultDirHandle, path: string, bytes: Uint8Array) => {
  const parts = path.split("/");
  const name = parts.pop()!;
  let dir = root;
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
  try {
    // A writable commits on close(), so a file is never half written under its name.
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(new Blob([part(bytes)]));
    await writable.close();
  } catch (err) {
    if (err instanceof DOMException && err.name === "QuotaExceededError") {
      throw new StorageQuotaError();
    }
    throw err;
  }
};

/**
 * Export vault: the § 2 tree (fiscode.json, documents/, _fiscode/versions and trash, and the
 * latest CSV in exports/; never backups/) as a plain zip, or written into a picked folder. The
 * same contents as a backup, unencrypted, so `readBackup` restores an exported zip too. Like a
 * backup, it also writes the latest CSV into this vault's exports/ (D8).
 * - progress: `reading` (1 step), `collecting` (one per document and referenced sha), then
 *   `zipping` (1 step) or `writing` (one per file; fiscode.json is written last, so a folder
 *   without it is an export that didn't finish);
 * - cancel: `signal`; throws its reason (an AbortError DOMException) between files. A cancelled
 *   folder export leaves the files it wrote and no fiscode.json.
 * Throws VaultBusyError (another tab holds the vault), VaultMigratingError and
 * VaultMigrationIncompleteError (the migration isn't done), StorageQuotaError (the folder is
 * full); a picked folder's own errors (e.g. NotAllowedError when permission lapsed) pass through.
 */
export const exportVault = async (
  options: {
    target?: ExportVaultTarget;
    createdAt?: string;
    build?: string;
    onProgress?: (p: ExportVaultProgress) => void;
    signal?: AbortSignal;
  } = {},
): Promise<ExportVaultResult> => {
  assertVaultWritable();
  const target = options.target ?? { kind: "zip" };
  const progress = options.onProgress ?? (() => {});
  return withVaultLock(async () => {
    options.signal?.throwIfAborted();
    progress({ phase: "reading", done: 0, total: 1 });
    const bundle = await buildBundle({ includeDeleted: true, includeHistory: true });
    const paths = await documentVaultPaths();
    progress({ phase: "reading", done: 1, total: 1 });
    const contents = await buildVaultContents(bundle, getVaultStore(), {
      createdAt: options.createdAt ?? new Date().toISOString(),
      build: options.build,
      paths,
      signal: options.signal,
      onProgress: (p) => progress({ ...p, phase: "collecting" }),
    });
    // D8: the latest CSV in the vault's exports/ on every export and backup (§ 8).
    const [, [csvPath, csvBytes]] = contents.entries as [unknown, [string, Uint8Array]];
    await getVaultStore().write(csvPath, new Blob([part(csvBytes)], { type: "text/csv" }));
    if (target.kind === "zip") {
      progress({ phase: "zipping", done: 0, total: 1 });
      const bytes = zipEntries(contents.entries);
      progress({ phase: "zipping", done: 1, total: 1 });
      return {
        kind: "zip",
        blob: new Blob([part(bytes)], { type: "application/zip" }),
        fileName: exportVaultFileName(contents.date),
        manifest: contents.manifest,
      };
    }
    const [manifestEntry, ...rest] = contents.entries;
    const order = [...rest, manifestEntry!];
    for (const [i, [path, bytes]] of order.entries()) {
      options.signal?.throwIfAborted();
      progress({ phase: "writing", done: i, total: order.length });
      await writeInto(target.dir, path, bytes);
    }
    progress({ phase: "writing", done: order.length, total: order.length });
    return { kind: "folder", files: order.length, manifest: contents.manifest };
  });
};
