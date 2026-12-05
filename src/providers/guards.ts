/** @description A string that may be unset: `undefined` or empty is `undefined`. */
export const nonEmpty = (value: null | string | undefined): string | undefined =>
	value === undefined || value === null || value === '' ? undefined : value

/**
 * @description A number that may be unset, checked the way JavaScript truthiness does: `undefined`,
 * `0` and `NaN` are unset.
 */
export const isSetNumber = (value: null | number | undefined): value is number =>
	value !== undefined && value !== null && value !== 0 && !Number.isNaN(value)

/** @description A plain JSON object (not null, not an array). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

/** @description `parseInt` semantics: the leading integer of a string (`'720p'` → 720), else NaN. */
export const leadingInt = (value: string): number =>
	// oxlint-disable-next-line unicorn/prefer-number-coercion -- reads the leading digits ('720p' → 720), which Number() rejects
	Number.parseInt(value, 10)

/** @description `parseFloat` semantics: the leading number of a string (`'1.5s'` → 1.5), else NaN. */
export const leadingFloat = (value: string): number =>
	// oxlint-disable-next-line unicorn/prefer-number-coercion -- reads the leading number ('1.5s' → 1.5; '' → NaN), unlike Number()
	Number.parseFloat(value)

/**
 * @description A provider object as the neutral `providerData` record (a shallow copy, so the
 * typed interface needs no assertion).
 */
export const toProviderData = (value: object): Record<string, unknown> => ({ ...value })
