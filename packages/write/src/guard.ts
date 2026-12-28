import { timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";

export const WRITE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_BODY_BYTES = 64 * 1024;

export const assertWriteId = (id: string): string => {
  if (!WRITE_ID_RE.test(id)) {
    throw new Error("Write id must be 1-128 letters, digits, _ or -");
  }
  return id;
};

/** Resolve `inbox/<id>.json` and refuse a path that leaves the inbox directory. */
export const inboxFile = (inboxDir: string, id: string): string => {
  assertWriteId(id);
  const root = resolve(inboxDir);
  const file = resolve(root, `${id}.json`);
  if (file !== root && !file.startsWith(root + sep)) {
    throw new Error("Write id resolves outside the inbox");
  }
  return file;
};

export const tokensMatch = (got: string, expected: string): boolean => {
  if (!got || !expected) return false;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

export const hostAllowed = (host: string | undefined): boolean => {
  if (!host) return false;
  const name = host.replace(/:\d+$/, "").toLowerCase();
  return name === "localhost" || name === "127.0.0.1" || name === "[::1]";
};

export const originAllowed = (origin: string | undefined, host: string | undefined): boolean => {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return hostAllowed(url.host) && (!host || url.host === host || hostAllowed(url.host));
  } catch {
    return false;
  }
};
