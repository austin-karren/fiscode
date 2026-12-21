import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PersistentStorageNote } from "./persistent-storage-note";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const stub = (persisted: boolean, persist: boolean) =>
  vi.stubGlobal("navigator", {
    storage: { persisted: async () => persisted, persist: vi.fn(async () => persist) },
  });

describe("PersistentStorageNote", () => {
  it("says protected when already persisted", async () => {
    stub(true, true);
    render(<PersistentStorageNote />);
    expect(await screen.findByRole("status")).toHaveTextContent(/^Protected/);
  });
  it("asks, and says not protected when the browser declines", async () => {
    stub(false, false);
    render(<PersistentStorageNote />);
    expect(await screen.findByRole("status")).toHaveTextContent(/^Not protected/);
    expect(screen.getByRole("button", { name: "Ask again" })).toBeInTheDocument();
  });
  it("says protected when the ask is granted", async () => {
    stub(false, true);
    render(<PersistentStorageNote />);
    expect(await screen.findByRole("status")).toHaveTextContent(/^Protected/);
  });
});
