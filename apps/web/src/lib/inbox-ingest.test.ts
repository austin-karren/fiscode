import { describe, expect, it, vi } from "vitest";

const { applyWriteEnvelope } = vi.hoisted(() => ({
  applyWriteEnvelope: vi.fn(async (envelope: { id: string }) => ({
    id: envelope.id,
    skipped: false,
    results: [],
  })),
}));

vi.mock("@fiscode/db", () => ({
  applyWriteEnvelope,
  parseWriteEnvelope: (raw: unknown) => raw,
  pickedFolderHandle: () => undefined,
  vaultPermissionState: async () => "opfs",
  isNotFound: () => false,
}));

import { applyPendingExternalWrites, listPendingExternalWrites } from "./inbox-ingest";

describe("external write inbox", () => {
  it("lists pending envelopes and applies them only when asked", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo) => {
      const url = String(input);
      if (url.includes("/pending")) {
        return new Response(
          JSON.stringify({
            writes: [{ v: 1, id: "write_1", writes: [{ op: "upsert_client", name: "Stott" }] }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const pending = await listPendingExternalWrites();
    expect(pending.envelopes).toHaveLength(1);
    expect(applyWriteEnvelope).not.toHaveBeenCalled();
    expect(await applyPendingExternalWrites(pending)).toBe(1);
    expect(applyWriteEnvelope).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
