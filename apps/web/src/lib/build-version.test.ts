import { describe, expect, it } from "vitest";

import { formatBuildVersion } from "./build-version";

const builtAt = "2026-12-02T19:40:55.123Z";

describe("formatBuildVersion", () => {
  it("uses the first 7 chars of the Vercel sha", () => {
    expect(
      formatBuildVersion({ vercelSha: "9bbf5262c0ffee1234", gitSha: "abc1234", builtAt }),
    ).toBe("build 9bbf526 · 2026-12-02 19:40Z");
  });

  it("falls back to the git short sha", () => {
    expect(formatBuildVersion({ gitSha: "abc1234", builtAt })).toBe(
      "build abc1234 · 2026-12-02 19:40Z",
    );
  });

  it("falls back to dev when no sha is known", () => {
    expect(formatBuildVersion({ builtAt })).toBe("build dev · 2026-12-02 19:40Z");
  });

  it("treats empty strings as missing", () => {
    expect(formatBuildVersion({ vercelSha: "", gitSha: "", builtAt })).toBe(
      "build dev · 2026-12-02 19:40Z",
    );
  });

  it("formats the date in UTC", () => {
    expect(formatBuildVersion({ gitSha: "abc1234", builtAt: "2026-01-05T03:07:00-05:00" })).toBe(
      "build abc1234 · 2026-01-05 08:07Z",
    );
  });

  it("shows dev · <sha> on the local dev server", () => {
    expect(formatBuildVersion({ gitSha: "abc1234", builtAt, isDev: true })).toBe("dev · abc1234");
    expect(formatBuildVersion({ builtAt, isDev: true })).toBe("dev");
  });
});
