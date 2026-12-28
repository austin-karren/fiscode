// Node exposes navigator without Web Locks. The vault busy-tab test holds
// fiscode-vault the way a second browser tab would.
type LockCallback = (lock: unknown) => Promise<unknown>;

const held = new Map<string, Promise<unknown>>();

const locks = {
  async request(
    name: string,
    optionsOrCallback: { ifAvailable?: boolean } | LockCallback,
    maybeCb?: LockCallback,
  ) {
    const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
    const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCb!;
    while (held.has(name)) {
      if (options.ifAvailable) return callback(null);
      await held.get(name);
    }
    const p = callback({ name });
    held.set(
      name,
      p.catch(() => {}),
    );
    try {
      return await p;
    } finally {
      held.delete(name);
    }
  },
};

const nav = globalThis.navigator as { locks?: unknown } | undefined;
if (nav && !nav.locks) {
  Object.defineProperty(nav, "locks", { configurable: true, value: locks });
}
