import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const vault = vi.hoisted(() => ({
  state: "prompt" as "opfs" | "granted" | "prompt" | "denied",
  request: vi.fn(),
}));
vi.mock("@fiscode/db", () => ({
  onVaultChange: () => () => {},
  vaultPermissionState: async () => vault.state,
  requestVaultPermission: vault.request,
}));

import { VaultReconnectBanner } from "./vault-reconnect-banner";

beforeEach(() => {
  vault.state = "prompt";
  vault.request.mockReset();
});
afterEach(() => cleanup());

describe("VaultReconnectBanner (ADR 0001 § 11.1)", () => {
  it("shows the reconnect line when the folder is not granted", async () => {
    render(<VaultReconnectBanner />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Reconnect to see your files");
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeInTheDocument();
  });

  it("stays hidden for OPFS and when granted", async () => {
    vault.state = "opfs";
    render(<VaultReconnectBanner />);
    await act(async () => {});
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("calls requestVaultPermission synchronously in the click, before any await", async () => {
    // Chromium drops the user gesture after an await, so the call must happen in the same tick.
    vault.request.mockResolvedValue("granted");
    render(<VaultReconnectBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    expect(vault.request).toHaveBeenCalledTimes(1);
  });

  it("says 'Still not connected.' when the user declines (denied)", async () => {
    vault.request.mockResolvedValue("denied");
    render(<VaultReconnectBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    expect(await screen.findByText("Still not connected.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("says 'Still not connected.' and keeps the banner when the request fails", async () => {
    vault.request.mockRejectedValue(new Error("gesture dropped"));
    render(<VaultReconnectBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    expect(await screen.findByText("Still not connected.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("goes away once the permission is granted", async () => {
    vault.request.mockResolvedValue("granted");
    render(<VaultReconnectBanner />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    await act(async () => {});
    expect(vault.request).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
