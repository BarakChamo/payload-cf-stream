import { createHmac, timingSafeEqual } from 'node:crypto'

import { nonEmpty } from '../guards.js'
import type { StreamVideo } from './types.js'

export type WebhookVerificationResult =
	| { ok: false; reason: 'invalid_signature' | 'malformed_header' | 'missing_header' | 'stale' }
	| { ok: true; timestamp: number }

export const WEBHOOK_SIGNATURE_HEADER = 'webhook-signature'

/** @description Parses `time=1230811200,sig1=60493ec9...` into its parts. */
export const parseWebhookSignatureHeader = (
	header: string,
): { signatures: string[]; time: number } | null => {
	let time: number | undefined
	const signatures: string[] = []
	for (const part of header.split(',').filter((p) => p.includes('='))) {
		const idx = part.indexOf('=')
		const key = part.slice(0, idx).trim()
		const value = part.slice(idx + 1).trim()
		if (key === 'time') {
			time = Number(value)
		} else if (/^sig\d+$/u.test(key) && value !== '') {
			signatures.push(value)
		}
	}
	if (time === undefined || !Number.isFinite(time) || signatures.length === 0) {
		return null
	}
	return { signatures, time }
}

/** @description Computes the hex HMAC-SHA256 signature Cloudflare sends for a webhook body. */
export const computeWebhookSignature = (
	secret: string,
	time: number | string,
	rawBody: string,
): string => createHmac('sha256', secret).update(`${time}.${rawBody}`).digest('hex')

/** @description Builds a valid `Webhook-Signature` header value. Handy for tests and local tooling. */
export const createWebhookSignatureHeader = (
	secret: string,
	rawBody: string,
	time: number = Math.floor(Date.now() / 1000),
): string => `time=${time},sig1=${computeWebhookSignature(secret, time, rawBody)}`

/**
 * @description Verifies a Cloudflare Stream webhook request.
 *
 * @param rawBody The exact request body string – do not re-serialise parsed JSON.
 * @param toleranceSeconds Reject signatures older/newer than this (0 disables the check).
 * @see https://developers.cloudflare.com/stream/manage-video-library/using-webhooks/
 */
export const verifyWebhookSignature = ({
	header,
	now = Math.floor(Date.now() / 1000),
	rawBody,
	secret,
	toleranceSeconds = 300,
}: {
	header: null | string | undefined
	now?: number
	rawBody: string
	secret: string
	toleranceSeconds?: number
}): WebhookVerificationResult => {
	if (header === null || header === undefined || header === '') {
		return { ok: false, reason: 'missing_header' }
	}
	const parsed = parseWebhookSignatureHeader(header)
	if (!parsed) {
		return { ok: false, reason: 'malformed_header' }
	}
	if (toleranceSeconds > 0 && Math.abs(now - parsed.time) > toleranceSeconds) {
		return { ok: false, reason: 'stale' }
	}
	const expected = Buffer.from(computeWebhookSignature(secret, parsed.time, rawBody), 'hex')
	const match = parsed.signatures.some((sig) => {
		if (!/^[0-9a-f]+$/iu.test(sig)) {
			return false
		}
		const candidate = Buffer.from(sig, 'hex')
		return candidate.length === expected.length && timingSafeEqual(candidate, expected)
	})
	return match ? { ok: true, timestamp: parsed.time } : { ok: false, reason: 'invalid_signature' }
}

/**
 * @description Normalises the error fields on a status object (docs use both errReason* and
 * errorReason*).
 */
export const normalizeVideoError = (
	video: Pick<StreamVideo, 'status'>,
): { code?: string; text?: string } => {
	const status = video.status
	if (!status) {
		return {}
	}
	const code = nonEmpty(status.errorReasonCode) ?? nonEmpty(status.errReasonCode)
	const text = nonEmpty(status.errorReasonText) ?? nonEmpty(status.errReasonText)
	return { code, text }
}
