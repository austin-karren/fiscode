import { memoryDir } from "@fiscode/db";
import { describe, expect, it } from "vitest";
import { latestFolderCsv } from "./vault-folder-restore";

const put = async (root: ReturnType<typeof memoryDir>, dir: string, name: string, text: string) => {
  const d = await root.getDirectoryHandle(dir, { create: true });
  const w = await (await d.getFileHandle(name, { create: true })).createWritable();
  await w.write(new Blob([text]));
  await w.close();
};

describe("latestFolderCsv", () => {
  it("returns the newest full CSV in exports/", async () => {
    const root = memoryDir();
    await put(root, "exports", "fiscode-full-backup-2026-11-02.csv", "old");
    await put(root, "exports", "fiscode-full-backup-2026-12-01.csv", "new");
    await put(root, "exports", "fiscode-2026-tax-year.csv", "yearly");
    expect(await latestFolderCsv(root)).toEqual({
      name: "fiscode-full-backup-2026-12-01.csv",
      text: "new",
    });
  });

  it("is undefined without exports/ or without a full CSV", async () => {
    const root = memoryDir();
    expect(await latestFolderCsv(root)).toBeUndefined();
    await put(root, "exports", "fiscode-2026-tax-year.csv", "yearly");
    expect(await latestFolderCsv(root)).toBeUndefined();
  });
});
