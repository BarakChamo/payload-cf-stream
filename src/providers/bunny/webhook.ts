/**
 * @description Bunny Stream webhook verification. Bunny signs the raw body with HMAC-SHA256, keyed with the
 * library's Read-Only API key, and sends no timestamp header.
 *
 * @see https://bunny.net/docs/stream/webhooks
 */
import { createHmac } from 'node:crypto'

import { isRecord } from '../guards.js'
import { hexEquals } from './signing.js'
import type { BunnyWebhookPayload } from './types.js'

export const BUNNY_SIGNATURE_HEADER = 'x-bunnystream-signature'
export const BUNNY_SIGNATURE_VERSION_HEADER = 'x-bunnystream-signature-version'
export const BUNNY_SIGNATURE_ALGORITHM_HEADER = 'x-bunnystream-signature-algorithm'

/** @description Lowercase hex HMAC-SHA256 of the raw body. */
export const computeBunnyWebhookSignature = (secret: string, rawBody: string): string =>
	createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')

/** @description The headers Bunny sends with a webhook. Handy for tests and local tooling. */
export const bunnyWebhookHeaders = (secret: string, rawBody: string): Record<string, string> => ({
	'content-type': 'application/json',
	[BUNNY_SIGNATURE_ALGORITHM_HEADER]: 'hmac-sha256',
	[BUNNY_SIGNATURE_HEADER]: computeBunnyWebhookSignature(secret, rawBody),
	[BUNNY_SIGNATURE_VERSION_HEADER]: 'v1',
})

export type BunnyWebhookVerification =
	| {
			ok: false
			reason:
				| 'invalid_signature'
				| 'missing_header'
				| 'unsupported_algorithm'
				| 'unsupported_version'
	  }
	| { ok: true }

type HeaderSource = Headers | Record<string, string | undefined>

/** @description Anything with a `get` method is read as `Headers` (e.g. another realm's). */
const isHeaders = (headers: HeaderSource): headers is Headers =>
	typeof Reflect.get(headers, 'get') === 'function'

const header = (headers: HeaderSource, name: string): null | string => {
	if (isHeaders(headers)) {
		return headers.get(name)
	}
	const key = Object.keys(headers).find((k) => k.toLowerCase() === name)
	return key === undefined || key === '' ? null : (headers[key] ?? null)
}

/**
 * @description Verifies a Bunny Stream webhook.
 *
 * @param rawBody The exact request body string; do not re-serialise parsed JSON.
 * @param secret The library's Read-Only API key (Bunny signs webhooks with it; there's no separate
 *   secret).
 */
export const verifyBunnyWebhook = ({
	headers,
	rawBody,
	secret,
}: {
	headers: HeaderSource
	rawBody: string
	secret: string
}): BunnyWebhookVerification => {
	const signature = header(headers, BUNNY_SIGNATURE_HEADER)
	if (signature === null || signature === '') {
		return { ok: false, reason: 'missing_header' }
	}
	// Bunny's docs: always check both before computing the signature.
	const version = header(headers, BUNNY_SIGNATURE_VERSION_HEADER)
	const algorithm = header(headers, BUNNY_SIGNATURE_ALGORITHM_HEADER)
	if (version === null || version === '' || algorithm === null || algorithm === '') {
		return { ok: false, reason: 'missing_header' }
	}
	if (version.toLowerCase() !== 'v1') {
		return { ok: false, reason: 'unsupported_version' }
	}
	if (algorithm.toLowerCase() !== 'hmac-sha256') {
		return { ok: false, reason: 'unsupported_algorithm' }
	}
	return hexEquals(signature.trim(), computeBunnyWebhookSignature(secret, rawBody))
		? { ok: true }
		: { ok: false, reason: 'invalid_signature' }
}

/**
 * @description Parses Bunny's UTC timestamps, which may come without a time zone. Returns ms, or
 * null.
 */
export const parseBunnyDate = (value: null | string | undefined): null | number => {
	if (value === null || value === undefined || value === '') {
		return null
	}
	const withZone = /(?:Z|[+-]\d\d:?\d\d)$/iu.test(value) ? value : `${value}Z`
	const ms = Date.parse(withZone)
	return Number.isFinite(ms) ? ms : null
}

/** @description Normalises a Bunny date to an ISO string (UTC), or null. */
export const bunnyDateToIso = (value: null | string | undefined): null | string => {
	const ms = parseBunnyDate(value)
	return ms === null ? null : new Date(ms).toISOString()
}

/** @description Checks the shape of a parsed webhook body. */
export const isBunnyWebhookPayload = (value: unknown): value is BunnyWebhookPayload =>
	isRecord(value) && typeof value.VideoGuid === 'string' && typeof value.Status === 'number'
