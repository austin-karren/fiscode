export type PersistState = "granted" | "not-granted" | "unsupported";

type StorageLike = { persist?: () => Promise<boolean>; persisted?: () => Promise<boolean> };
const storageOf = (nav: object = navigator): StorageLike | undefined =>
  (nav as { storage?: StorageLike }).storage;

/** Whether the browser already keeps this site's data persistently. No prompt. */
export const readPersisted = async (nav: object = navigator): Promise<PersistState> => {
  const s = storageOf(nav);
  if (!s?.persisted) return "unsupported";
  try {
    return (await s.persisted()) ? "granted" : "not-granted";
  } catch {
    return "unsupported";
  }
};

/**
 * Asks the browser to keep the data through storage pressure and "clear recent history"
 * (navigator.storage.persist()). Some browsers decide silently, others from engagement, so the
 * answer is read back and shown, never assumed.
 */
export const requestPersisted = async (nav: object = navigator): Promise<PersistState> => {
  const s = storageOf(nav);
  if (!s?.persist) return "unsupported";
  try {
    return (await s.persist()) ? "granted" : "not-granted";
  } catch {
    return "unsupported";
  }
};
