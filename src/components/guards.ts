/** @description Runtime checks for values typed `unknown` (row data, JSON bodies, caught errors). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

/** @description `value` if it is a string, else `undefined`. */
export const stringOrUndefined = (value: unknown): string | undefined =>
	typeof value === 'string' ? value : undefined

/** @description `value` if it is a number or `null`, else `undefined`. */
export const numberOrNullish = (value: unknown): null | number | undefined => {
	if (typeof value === 'number' || value === null) {
		return value
	}
	return undefined
}

/** @description `value` if it is a boolean, else `undefined`. */
export const booleanOrUndefined = (value: unknown): boolean | undefined =>
	typeof value === 'boolean' ? value : undefined

/** @description `value` if it is a string or `null`, else `undefined`. */
export const stringOrNullish = (value: unknown): null | string | undefined => {
	if (typeof value === 'string' || value === null) {
		return value
	}
	return undefined
}

/** @description `value` if it is a document id (number or string) or `null`, else `undefined`. */
export const idOrNullish = (value: unknown): null | number | string | undefined => {
	if (typeof value === 'number' || typeof value === 'string' || value === null) {
		return value
	}
	return undefined
}
