/**
 * @description Typed helpers for the unit suites in test/unit. Test doubles are deliberately partial
 * and some inputs are deliberately invalid; `stub` is the one place that boundary is typed, so each
 * test states the shape it passes instead of asserting with `as never` at every call site.
 */

/**
 * @description Types a test double (a partial object, a deliberately invalid input, a parsed JSON
 * body) as the type its call site expects. `T` is inferred from that call site.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters, typescript/no-unsafe-type-assertion -- the single typed boundary for test doubles and deliberately invalid inputs: T is what the code under test expects, and the test's assertions check the behaviour
export const stub = <T>(value: unknown): T => value as T

/**
 * @description `value`, failing the test with a clear message when it is `null` or `undefined`
 * (where the code under test is expected to have produced it).
 */
export const must = <T>(value: T, what = 'value'): NonNullable<T> => {
	if (value === null || value === undefined) {
		throw new Error(`expected ${what} to be present, got ${String(value)}`)
	}
	return value
}

/** @description Parses a response body as `T`. */
export const json = async <T>(res: Response): Promise<T> => stub<T>(await res.json())
