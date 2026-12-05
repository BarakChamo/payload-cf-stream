import type { CollectionSlug, Payload } from 'payload'

/**
 * @description Type guards for values that cross a trust boundary (JSON, user config, Payload
 * docs).
 */

/** @description A non-null object (arrays included), i.e. a value whose properties can be read. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

/** @description Whether `slug` names a collection registered on this Payload instance. */
export const isCollectionSlug = (payload: Payload, slug: string): slug is CollectionSlug =>
	Object.hasOwn(payload.collections, slug)

/** @description A string with at least one character (the truthiness check for optional strings). */
export const isNonEmptyString = (value: unknown): value is string =>
	typeof value === 'string' && value !== ''

/**
 * @description A caught value's message: an `Error`'s (or error-like object's) `message`, else the
 * value stringified.
 */
export const errorMessage = (error: unknown): string => {
	if (error instanceof Error) {
		return error.message
	}
	const message = isRecord(error) ? error.message : undefined
	return typeof message === 'string' ? message : String(error)
}

/**
 * @description Widens a value typed as always present to possibly `undefined`, for values the types
 * promise but some Payload versions or callers don't set at runtime.
 */
export const optional = <T>(value: T): T | undefined => value

/**
 * @description A collection slug from the plugin options. Payload's generated `CollectionSlug` union
 * can't know user-configured slugs; Payload checks them when it sanitizes the config.
 */
export const slugOf = (slug: string): CollectionSlug =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- user-configured slug (see above); there is nothing to narrow it against at config time
	slug as CollectionSlug

/**
 * @description JavaScript truthiness as a type guard, for validating options that untyped (JS)
 * callers may pass in any shape: `isTruthy(x)` behaves exactly like `if (x)`.
 */
export const isTruthy = <T>(
	value: T,
): value is Exclude<T, '' | 0 | 0n | false | null | undefined> => Boolean(value)

/**
 * @description An untrusted value as text, for echoing request input into messages and ids: strings
 * as-is, other primitives stringified (`null` is `'null'`), objects as JSON.
 */
export const textOf = (value: unknown): string => {
	if (typeof value === 'object' && value !== null) {
		return JSON.stringify(value)
	}
	return String(value)
}

/** @description The string, or undefined when it is unset or empty (`value || undefined`). */
export const nonEmpty = (value: string | undefined): string | undefined =>
	value === undefined || value === '' ? undefined : value

/**
 * @description A registered collection's config. Payload types `payload.collections` by the app's
 * generated slugs, or as a plain record without them; this reads it the same way under both.
 */
export const collectionConfig = (payload: Payload, slug: CollectionSlug) =>
	optional(payload.collections[slug])?.config
