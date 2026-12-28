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
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (url.includes("/pending")) {
        return json({
          writes: [{ v: 1, id: "write 1", writes: [{ op: "upsert_client", name: "Stott" }] }],
        });
      }
      return json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const pending = await listPendingExternalWrites();
    expect(pending.envelopes).toHaveLength(1);
    expect(applyWriteEnvelope).not.toHaveBeenCalled();
    expect(await applyPendingExternalWrites(pending)).toBe(1);
    expect(applyWriteEnvelope).toHaveBeenCalledTimes(1);
    const ackUrl = fetchMock.mock.calls
      .map(([input]) => (input instanceof Request ? input.url : String(input)))
      .find((url) => url.includes("/ack"));
    expect(ackUrl).toContain("/local-api/writes/write%201/ack");
    vi.unstubAllGlobals();
  });
});
