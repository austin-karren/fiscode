# @fiscode/to

One tiny function that turns a throw or rejection into a value. Modeled on ShipTrac's
`@shiptrac/try` (`tryAsync` + `trySafe`), collapsed into a single zod-`safeParse`-style entry point.

```ts
import { to } from "@fiscode/to";

// async: pass a promise (or an async thunk)
const { data, error } = await to(db.insert(users).values(u));
if (error) return report(error); // data: null
use(data); // data: T

// sync: pass a thunk
const parsed = to(() => JSON.parse(raw));

// typed errors: optional mapper from the caught `unknown`
const r = to(
  () => JSON.parse(raw),
  (e) => new ParseError(String(e)),
); // Result<any, ParseError>
```

## API

```ts
to(promise, mapError?)      -> Promise<Result<T, E>>
to(() => Promise, mapError?) -> Promise<Result<T, E>>
to(() => value, mapError?)   -> Result<T, E>
type Result<T, E = Error> = { data: T; error: null } | { data: null; error: E };
```

## Design decisions

- **One function, overloaded.** The return is sync or async depending on the input, as with
  `safeParse`/`safeParseAsync` but without a second name.
- **`E` defaults to `Error`**, as in ShipTrac, so `if (error)` narrows. Supply a mapper to get a different `E`, inferred from the mapper's return.
- **Errors are normalised.** Without a mapper, non-Error throws (strings, `null`, objects) become an
  `Error` with the original as `cause`; real Errors pass through by identity (so `AbortError` checks
  work). Hence `E = Error` is true, not just asserted, and `error` is never nullish.
- **Thunks catch sync throws too**, including from functions that would return a promise.
- **No `orThrow`, no chaining.** Rethrowing is `if (error) throw error`; it does not earn a method.
- Not for `try/finally`, cleanup or `AbortSignal` flows: keep those as `try/finally`.
