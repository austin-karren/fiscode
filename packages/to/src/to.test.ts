import { describe, expect, expectTypeOf, it } from "vitest";
import { to, type Result } from "./index.ts";

describe("to", () => {
  it("resolves a promise to data", async () => {
    const r = await to(Promise.resolve(1));
    expect(r).toEqual({ data: 1, error: null });
    expectTypeOf(r).toEqualTypeOf<Result<number, Error>>();
  });

  it("captures a rejection", async () => {
    const boom = new Error("boom");
    expect(await to(Promise.reject(boom))).toEqual({ data: null, error: boom });
  });

  it("runs a sync thunk", () => {
    const r = to(() => JSON.parse('{"a":1}') as { a: number });
    expect(r).toEqual({ data: { a: 1 }, error: null });
    expectTypeOf(r).toEqualTypeOf<Result<{ a: number }, Error>>();
  });

  it("captures a sync throw", () => {
    const r = to(() => JSON.parse("{"));
    expect(r.data).toBeNull();
    expect(r.error).toBeInstanceOf(SyntaxError);
  });

  it("awaits a thunk that returns a promise", async () => {
    const r = to(async () => "x");
    expect(r).toBeInstanceOf(Promise);
    expect(await r).toEqual({ data: "x", error: null });
  });

  it("captures a rejecting async thunk", async () => {
    const e = new Error("no");
    expect(await to(async () => Promise.reject(e))).toEqual({ data: null, error: e });
  });

  it("captures a sync throw from a promise-typed thunk as a rejected-style result", async () => {
    const e = new Error("sync");
    const r = to((): Promise<number> => {
      throw e;
    });
    expect(await r).toEqual({ data: null, error: e });
  });

  it("maps errors and infers E", async () => {
    class MyErr {
      constructor(readonly msg: string) {}
    }
    const r = to(
      () => JSON.parse("{"),
      (e) => new MyErr(String(e)),
    );
    expectTypeOf(r).toEqualTypeOf<Result<any, MyErr>>();
    expect(r.error).toBeInstanceOf(MyErr);
    const a = await to(Promise.reject(new Error("x")), (e) => (e as Error).message);
    expect(a).toEqual({ data: null, error: "x" });
  });

  it("narrows on error", async () => {
    const r = await to(Promise.resolve(5));
    if (r.error) {
      expectTypeOf(r.data).toEqualTypeOf<null>();
      return;
    }
    expectTypeOf(r.data).toEqualTypeOf<number>();
  });

  it("never yields a nullish error", async () => {
    const r = await to(Promise.reject(undefined));
    expect(r.error).toBeInstanceOf(Error);
    expect(
      to((): number => {
        throw null;
      }).error,
    ).toBeInstanceOf(Error);
  });

  it("keeps falsy data intact", () => {
    expect(to(() => 0)).toEqual({ data: 0, error: null });
  });

  it("wraps non-Error throws, keeping the cause", async () => {
    const r = await to(Promise.reject("nope"));
    expect(r.error).toBeInstanceOf(Error);
    expect(r.error?.message).toBe("nope");
    expect(r.error?.cause).toBe("nope");
    const o = { code: 1 };
    expect(
      to((): number => {
        throw o;
      }).error?.cause,
    ).toBe(o);
  });

  it("passes Errors through by identity (AbortError stays detectable)", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    const r = await to(Promise.reject(abort));
    expect(r.error).toBe(abort);
    expect(r.error?.name).toBe("AbortError");
  });

  it("does not leave an unhandled rejection when the result is ignored", async () => {
    const g = globalThis as any;
    const proc = g.process;
    const seen: unknown[] = [];
    const h = (e: unknown) => seen.push(e);
    proc.on("unhandledRejection", h);
    void to(Promise.reject(new Error("ignored")));
    await new Promise((r) => g.setTimeout(r, 10));
    proc.off("unhandledRejection", h);
    expect(seen).toEqual([]);
  });

  it("a mapper returning nullish still yields a truthy error", () => {
    const r = to(
      (): number => {
        throw new Error("x");
      },
      () => undefined as unknown as Error,
    );
    expect(r.error).toBeInstanceOf(Error);
  });
});
