/**
 * @description Narrows a value the test knows is present, failing loudly (with `what` in the message) when it
 * is not. Replaces non-null assertions, which would only fail later with an opaque TypeError.
 */
export const defined = <T>(value: T, what = 'value'): NonNullable<T> => {
	if (value === null || value === undefined) {
		throw new Error(`Expected ${what} to be defined, got ${String(value)}`)
	}
	return value
}
