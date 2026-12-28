/** Successful outcome. */
export type Success<T> = { data: T; error: null };
/** Failed outcome. */
export type Failure<E> = { data: null; error: E };
/** Discriminated union: narrow by checking `error`. */
export type Result<T, E = Error> = Success<T> | Failure<E>;

type Source<T> = PromiseLike<T> | (() => T);

/** Normalises a caught value so `error` is never nullish (keeps the union discriminable). */
function fail<E>(caught: unknown, map?: (e: unknown) => E): Failure<E> {
  const error = map ? map(caught) : (caught as E);
  if (error === null || error === undefined) {
    return { data: null, error: new Error("Threw a nullish value", { cause: caught }) as E };
  }
  return { data: null, error };
}

function ok<T>(data: T): Success<T> {
  return { data, error: null };
}

/**
 * Turns a throw or rejection into a value. One entry point, zod-`safeParse` style.
 *
 * - `to(promise)` -> `Promise<Result<T>>`
 * - `to(() => sync)` -> `Result<T>`
 * - `to(async () => ...)` -> `Promise<Result<T>>` (a thunk returning a promise is awaited)
 * - Optional second argument maps the caught `unknown` into your own error type `E`.
 *
 * Without a mapper `error` is typed `Error` (an assertion, as ShipTrac does).
 * A thrown `null`/`undefined` is wrapped in an `Error` so `error` is never nullish.
 *
 * @example
 * ```ts
 * const { data, error } = await to(db.insert(users).values(u));
 * if (error) return log(error);
 *
 * const parsed = to(() => JSON.parse(raw));
 * if (parsed.error) return;
 *
 * const r = to(() => JSON.parse(raw), (e) => new ParseError(String(e))); // E = ParseError
 * ```
 */
export function to<T, E = Error>(
  source: () => PromiseLike<T>,
  mapError?: (e: unknown) => E,
): Promise<Result<T, E>>;
export function to<T, E = Error>(
  source: PromiseLike<T>,
  mapError?: (e: unknown) => E,
): Promise<Result<T, E>>;
export function to<T, E = Error>(source: () => T, mapError?: (e: unknown) => E): Result<T, E>;
export function to<T, E = Error>(
  source: Source<T>,
  mapError?: (e: unknown) => E,
): Result<T, E> | Promise<Result<T, E>> {
  let value: T | PromiseLike<T>;
  try {
    value = typeof source === "function" ? source() : source;
  } catch (caught) {
    return fail(caught, mapError);
  }
  if (isThenable(value)) {
    return Promise.resolve(value).then(
      (data) => ok(data as T),
      (caught: unknown) => fail(caught, mapError),
    );
  }
  return ok(value);
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (
    v !== null &&
    (typeof v === "object" || typeof v === "function") &&
    typeof (v as { then?: unknown }).then === "function"
  );
}
