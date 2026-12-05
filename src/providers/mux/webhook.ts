import { createHmac, timingSafeEqual } from 'node:crypto'

import type { ProviderRef } from '../../core/provider.js'
import type { MuxWebhookEvent } from './types.js'

export const MUX_SIGNATURE_HEADER = 'mux-signature'

export type MuxWebhookVerificationResult =
	| { ok: false; reason: 'invalid_signature' | 'malformed_header' | 'missing_header' | 'stale' }
	| { ok: true; timestamp: number }

/** @description Parses `t=1565220904,v1=20c75c…[,v1=…]` into its timestamp and `v1` signatures. */
export const parseMuxSignatureHeader = (
	header: string,
): { signatures: string[]; timestamp: number } | null => {
	let timestamp: number | undefined
	const signatures: string[] = []
	for (const part of header.split(',')) {
		const idx = part.indexOf('=')
		if (idx === -1) {
			continue
		}
		const key = part.slice(0, idx).trim()
		const value = part.slice(idx + 1).trim()
		if (key === 't') {
			timestamp = /^\d+$/.test(value) ? Number(value) : Number.NaN
		} else if (key === 'v1' && value) {
			signatures.push(value)
		}
	}
	if (timestamp === undefined || !Number.isFinite(timestamp) || signatures.length === 0) {
		return null
	}
	return { signatures, timestamp }
}

/**
 * @description The hex HMAC-SHA256 Mux sends as `v1`: keyed with the webhook secret, over
 * `${t}.${rawBody}`.
 */
export const computeMuxSignature = (
	secret: string,
	timestamp: number | string,
	rawBody: string,
): string => createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')

/** @description Builds a valid `Mux-Signature` header value (tests and local tooling). */
export const createMuxSignatureHeader = (
	secret: string,
	rawBody: string,
	timestamp: number = Math.floor(Date.now() / 1000),
): string => `t=${timestamp},v1=${computeMuxSignature(secret, timestamp, rawBody)}`

/**
 * @description Verifies a Mux webhook request.
 *
 * @param rawBody The exact request body: do not re-serialise parsed JSON.
 * @param toleranceSeconds Reject timestamps further than this from now (0 disables the check).
 *   Default 300, like Mux's SDKs.
 * @see https://www.mux.com/docs/core/verify-webhook-signatures
 */
export const verifyMuxWebhookSignature = ({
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
}): MuxWebhookVerificationResult => {
	if (!header) {
		return { ok: false, reason: 'missing_header' }
	}
	const parsed = parseMuxSignatureHeader(header)
	if (!parsed) {
		return { ok: false, reason: 'malformed_header' }
	}
	const expected = Buffer.from(computeMuxSignature(secret, parsed.timestamp, rawBody), 'hex')
	const match = parsed.signatures.some((sig) => {
		if (!/^[0-9a-f]+$/i.test(sig)) {
			return false
		}
		const candidate = Buffer.from(sig, 'hex')
		return candidate.length === expected.length && timingSafeEqual(candidate, expected)
	})
	if (!match) {
		return { ok: false, reason: 'invalid_signature' }
	}
	if (toleranceSeconds > 0 && Math.abs(now - parsed.timestamp) > toleranceSeconds) {
		return { ok: false, reason: 'stale' }
	}
	return { ok: true, timestamp: parsed.timestamp }
}

const str = (value: unknown): string | undefined =>
	typeof value === 'string' && value ? value : undefined

/**
 * @description Events that never change what the plugin stores. Skipping them saves an asset read per event (Mux
 * gives each delivery 5 seconds, and rate-limits asset reads).
 */
const IGNORED_EVENTS = new Set([
	'video.asset.static_rendition.created',
	'video.asset.track.created',
	'video.upload.created',
])

/**
 * @description The asset (or pending upload) a Mux notification is about, or `null` for events the
 * plugin ignores (live streams, events that change nothing…). Deleted assets resolve to the asset,
 * whose read then comes back empty. Asset state is never taken from the payload: Mux may deliver
 * events twice or out of order, so the core re-reads the asset (`getAsset`) instead.
 */
export const muxEventRef = (event: MuxWebhookEvent): null | ProviderRef => {
	const { data, type } = event
	if (!data || typeof data !== 'object' || typeof type !== 'string') {
		return null
	}
	if (IGNORED_EVENTS.has(type)) {
		return null
	}
	if (type.startsWith('video.upload.')) {
		const uploadId =
			str(data.id) ?? (event.object?.type === 'upload' ? str(event.object.id) : undefined)
		if (!uploadId) {
			return null
		}
		// Without an asset yet, leave `assetId` out so it never masks one the document already has.
		const assetId = str(data.asset_id)
		return { ...(assetId ? { assetId } : {}), uploadId }
	}
	if (
		!type.startsWith('video.asset.') ||
		type === 'video.asset.live_stream_completed' ||
		IGNORED_EVENTS.has(type)
	) {
		return null
	}
	// Track and static rendition events carry the asset id in `data.asset_id`; asset events in `data.id`.
	const nested =
		type.startsWith('video.asset.track.') || type.startsWith('video.asset.static_rendition.')
	const assetId = nested
		? (str(data.asset_id) ?? (event.object?.type === 'asset' ? str(event.object.id) : undefined))
		: str(data.id)
	if (!assetId) {
		return null
	}
	const uploadId = nested ? undefined : str(data.upload_id)
	return { assetId, ...(uploadId ? { uploadId } : {}) }
}
