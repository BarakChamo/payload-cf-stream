/**
 * @description An on/off environment variable: `true`, `1`, `yes` or `on` (any case). Unset or
 * empty: undefined.
 */
export const envFlag = (value: string | undefined): boolean | undefined =>
	value === undefined || value === ''
		? undefined
		: ['1', 'on', 'true', 'yes'].includes(value.toLowerCase())
