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

import { ingestExternalWrites } from "./inbox-ingest";

describe("ingestExternalWrites", () => {
  it("applies pending envelopes from the local API once", async () => {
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
    expect(await ingestExternalWrites()).toBe(1);
    expect(applyWriteEnvelope).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
