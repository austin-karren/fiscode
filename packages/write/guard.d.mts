export const WRITE_ID_RE: RegExp;
export const MAX_BODY_BYTES: number;
export function assertWriteId(id: string): string;
export function inboxFile(inboxDir: string, id: string): string;
export function tokensMatch(got: string, expected: string): boolean;
export function hostAllowed(host: string | undefined): boolean;
export function originAllowed(origin: string | undefined, host: string | undefined): boolean;
