import { createSign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'

import { isRecord } from './guards.js'

const base64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url')

/** @description A decoded (unverified) JWT. */
export interface DecodedJwt {
	header: Record<string, unknown>
	payload: Record<string, unknown>
}

/**
 * @description Signs `{ header, payload }` as an RS256 JWT with `key` (the provider playback-token
 * format).
 */
export const signRs256Jwt = (
	header: Record<string, unknown>,
	payload: Record<string, unknown>,
	key: KeyObject,
): string => {
	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`
	const signature = createSign('RSA-SHA256').update(signingInput).sign(key)
	return `${signingInput}.${base64url(signature)}`
}

/** @description Decodes (without verifying) a JWT's header and payload. */
export const decodeJwt = (token: string): DecodedJwt => {
	const [h, p] = token.split('.')
	if (h === undefined || h === '' || p === undefined || p === '') {
		throw new Error('Malformed token')
	}
	const header: unknown = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'))
	const payload: unknown = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'))
	if (!isRecord(header) || !isRecord(payload)) {
		throw new Error('Malformed token')
	}
	return { header, payload }
}
