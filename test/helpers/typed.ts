/**
 * @description The single typed boundary for test data that crosses an untyped edge: parsed JSON bodies,
 * Payload documents of collections without generated types, partial test doubles, and deliberately
 * invalid inputs. `T` is what the caller expects (inferred from the call site where possible), and
 * the test's own assertions then check the behaviour.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters, typescript/no-unsafe-type-assertion -- the one place a test casts: T is the caller's expected shape, which its assertions then check
export const typed = <T>(value: unknown): T => value as T

/**
 * @description `typed` for Local API input the generated Payload types (dev/payload-types.ts) cannot
 * describe: fields a suite's plugin options add, ids that are numbers or strings depending on the
 * database adapter, or collections a suite registers at runtime. Payload validates it at runtime.
 */
export const untyped = (value: unknown): never => typed<never>(value)
