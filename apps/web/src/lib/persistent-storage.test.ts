import { describe, expect, it } from "vitest";
import { readPersisted, requestPersisted } from "./persistent-storage";

const nav = (s?: object) => ({ storage: s });

describe("persistent storage", () => {
  it("reads granted and not-granted without asking", async () => {
    expect(await readPersisted(nav({ persisted: async () => true }))).toBe("granted");
    expect(await readPersisted(nav({ persisted: async () => false }))).toBe("not-granted");
  });
  it("reports the answer persist() gives", async () => {
    expect(await requestPersisted(nav({ persist: async () => true }))).toBe("granted");
    expect(await requestPersisted(nav({ persist: async () => false }))).toBe("not-granted");
  });
  it("is unsupported without the API or when it throws", async () => {
    expect(await readPersisted(nav())).toBe("unsupported");
    expect(await requestPersisted(nav({}))).toBe("unsupported");
    expect(
      await requestPersisted(
        nav({
          persist: async () => {
            throw new Error("x");
          },
        }),
      ),
    ).toBe("unsupported");
  });
});
