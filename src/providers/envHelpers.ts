/**
 * @description Helpers shared by the providers' `env.ts` modules, which map environment variables
 * to provider options.
 */

type Env = Record<string, string | undefined>

/** @description A string variable: unset or empty is `undefined`. */
export const envString = (value: string | undefined): string | undefined =>
	value === undefined || value === '' ? undefined : value

/** @description A numeric variable: unset, empty or not a finite number is `undefined`. */
export const envNumber = (value: string | undefined): number | undefined => {
	if (value === undefined || value === '') {
		return undefined
	}
	const n = Number(value)
	return Number.isFinite(n) ? n : undefined
}

/** @description A shallow copy without the keys whose value is `undefined`. */
export const stripUndefined = <T extends object>(o: T): T => {
	const out = { ...o }
	for (const [key, value] of Object.entries(out)) {
		if (value === undefined) {
			Reflect.deleteProperty(out, key)
		}
	}
	return out
}

export type { Env }
