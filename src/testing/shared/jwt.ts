/** @description Just enough JWT for the fakes to check the RS256 playback tokens providers mint. */
import { verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import { isRecord } from './http.js'

export interface DecodedJwt {
	header: Record<string, unknown>
	payload: Record<string, unknown>
	/** @description The `header.payload` part the signature covers. */
	signed: string
	signature: Buffer
}

const decodePart = (part: string): Record<string, unknown> => {
	const parsed: unknown = JSON.parse(Buffer.from(part, 'base64url').toString())
	if (!isRecord(parsed)) {
		throw new TypeError('A JWT part must be a JSON object')
	}
	return parsed
}

/**
 * @description Splits and decodes a JWT: `malformed` when it doesn't have three parts, `invalid`
 * when a part isn't base64url JSON.
 */
export const decodeJwt = (token: string): 'invalid' | 'malformed' | DecodedJwt => {
	const [h, p, s] = token.split('.')
	if (h === undefined || h === '' || p === undefined || p === '' || s === undefined || s === '') {
		return 'malformed'
	}
	try {
		return {
			header: decodePart(h),
			payload: decodePart(p),
			signature: Buffer.from(s, 'base64url'),
			signed: `${h}.${p}`,
		}
	} catch {
		return 'invalid'
	}
}

/** @description A string claim, or `undefined` when absent or not a string. */
export const stringClaim = (claims: Record<string, unknown>, name: string): string | undefined => {
	const value = claims[name]
	return typeof value === 'string' ? value : undefined
}

/** @description A numeric claim, or `undefined` when absent or not a number. */
export const numberClaim = (claims: Record<string, unknown>, name: string): number | undefined => {
	const value = claims[name]
	return typeof value === 'number' ? value : undefined
}

/** @description True when the token is RS256 and signed by `key`. */
export const verifyRs256 = (jwt: DecodedJwt, key: KeyObject | undefined): boolean => {
	if (stringClaim(jwt.header, 'alg') !== 'RS256' || key === undefined) {
		return false
	}
	try {
		return verify('RSA-SHA256', Buffer.from(jwt.signed), key, jwt.signature)
	} catch {
		return false
	}
}
