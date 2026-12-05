/**
 * @description Helpers shared by the providers' `options.ts` modules, which validate options and
 * fill defaults.
 */

import { nonEmpty } from './guards.js'

export { nonEmpty } from './guards.js'

/** @description Trims a base URL and drops trailing slashes; unset or empty is `undefined`. */
export const trimBaseUrl = (url: string | undefined): string | undefined =>
	nonEmpty(url?.trim().replace(/\/+$/u, ''))

/** @description Whether `value` parses as an absolute URL. */
export const isAbsoluteUrl = (value: string): boolean => URL.canParse(value)

/**
 * @description Options arrive from JavaScript callers too, so the declared type is checked at
 * runtime.
 */
export const isOptionsObject = (options: unknown): boolean =>
	typeof options === 'object' && options !== null
