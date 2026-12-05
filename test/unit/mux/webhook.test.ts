import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import type { MuxWebhookEvent } from '../../../src/providers/mux/types.js'
import {
	computeMuxSignature,
	createMuxSignatureHeader,
	muxEventRef,
	parseMuxSignatureHeader,
	verifyMuxWebhookSignature,
} from '../../../src/providers/mux/webhook.js'
import { typed } from '../../helpers/typed.js'

const SECRET = 'whsec'
const BODY = JSON.stringify({
	data: { id: 'asset1', status: 'ready' },
	id: 'evt1',
	type: 'video.asset.ready',
})
const NOW = 1_700_000_000

describe('Mux webhook signatures', () => {
	it(`computes v1 as HMAC-SHA256(secret, \`\${t}.\${body}\`) in hex`, () => {
		expect(computeMuxSignature(SECRET, NOW, BODY)).toBe(
			createHmac('sha256', SECRET).update(`${NOW}.${BODY}`).digest('hex'),
		)
		expect(createMuxSignatureHeader(SECRET, BODY, NOW)).toBe(
			`t=${NOW},v1=${computeMuxSignature(SECRET, NOW, BODY)}`,
		)
	})

	it('accepts a valid signature', () => {
		const header = createMuxSignatureHeader(SECRET, BODY, NOW)
		expect(
			verifyMuxWebhookSignature({ header, now: NOW + 10, rawBody: BODY, secret: SECRET }),
		).toStrictEqual({ ok: true, timestamp: NOW })
	})

	it('rejects tampered bodies, wrong secrets and garbage signatures', () => {
		const header = createMuxSignatureHeader(SECRET, BODY, NOW)
		expect(
			verifyMuxWebhookSignature({ header, now: NOW, rawBody: `${BODY} `, secret: SECRET }),
		).toStrictEqual({ ok: false, reason: 'invalid_signature' })
		expect(
			verifyMuxWebhookSignature({ header, now: NOW, rawBody: BODY, secret: 'other' }),
		).toMatchObject({ reason: 'invalid_signature' })
		expect(
			verifyMuxWebhookSignature({
				header: `t=${NOW},v1=zz`,
				now: NOW,
				rawBody: BODY,
				secret: SECRET,
			}),
		).toMatchObject({ reason: 'invalid_signature' })
		expect(
			verifyMuxWebhookSignature({
				header: `t=${NOW},v1=abcd`,
				now: NOW,
				rawBody: BODY,
				secret: SECRET,
			}),
		).toMatchObject({ reason: 'invalid_signature' })
		// A valid signature for another timestamp doesn't transfer.
		const other = createMuxSignatureHeader(SECRET, BODY, NOW + 1).split(',')[1]
		expect(
			verifyMuxWebhookSignature({
				header: `t=${NOW},${other}`,
				now: NOW,
				rawBody: BODY,
				secret: SECRET,
			}),
		).toMatchObject({ reason: 'invalid_signature' })
	})

	it('rejects stale and far-future timestamps (default tolerance 300 s), unless disabled', () => {
		const header = createMuxSignatureHeader(SECRET, BODY, NOW)
		expect(
			verifyMuxWebhookSignature({ header, now: NOW + 301, rawBody: BODY, secret: SECRET }),
		).toStrictEqual({ ok: false, reason: 'stale' })
		expect(
			verifyMuxWebhookSignature({ header, now: NOW - 301, rawBody: BODY, secret: SECRET }),
		).toStrictEqual({ ok: false, reason: 'stale' })
		expect(
			verifyMuxWebhookSignature({ header, now: NOW + 300, rawBody: BODY, secret: SECRET }).ok,
		).toBe(true)
		expect(
			verifyMuxWebhookSignature({
				header,
				now: NOW + 9999,
				rawBody: BODY,
				secret: SECRET,
				toleranceSeconds: 0,
			}).ok,
		).toBe(true)
	})

	it('accepts any of several v1 signatures (secret rotation) and ignores other schemes', () => {
		const good = computeMuxSignature(SECRET, NOW, BODY)
		const header = `t=${NOW}, v0=${'0'.repeat(64)}, v1=${'f'.repeat(64)}, v1=${good}`
		expect(parseMuxSignatureHeader(header)).toStrictEqual({
			signatures: ['f'.repeat(64), good],
			timestamp: NOW,
		})
		expect(verifyMuxWebhookSignature({ header, now: NOW, rawBody: BODY, secret: SECRET }).ok).toBe(
			true,
		)
	})

	it('reports missing and malformed headers', () => {
		expect(
			verifyMuxWebhookSignature({ header: null, rawBody: BODY, secret: SECRET }),
		).toStrictEqual({
			ok: false,
			reason: 'missing_header',
		})
		for (const header of [
			'garbage',
			`t=${NOW}`,
			'v1=abc',
			't=soon,v1=abc',
			`time=${NOW},sig1=abc`,
		]) {
			// The header rides along so a failure names the case.
			expect({
				header,
				result: verifyMuxWebhookSignature({ header, rawBody: BODY, secret: SECRET }),
			}).toStrictEqual({
				header,
				result: { ok: false, reason: 'malformed_header' },
			})
		}
	})
})

const event = (
	type: string,
	data: Record<string, unknown>,
	object?: { id: string; type: string },
): MuxWebhookEvent => ({
	data,
	id: 'evt',
	...(object ? { object } : {}),
	type,
})

describe('muxEventRef', () => {
	it('links upload events by upload id (and asset id once created)', () => {
		expect(
			muxEventRef(
				event('video.upload.asset_created', { asset_id: 'a1', id: 'u1', status: 'asset_created' }),
			),
		).toStrictEqual({ assetId: 'a1', uploadId: 'u1' })
		expect(
			muxEventRef(event('video.upload.cancelled', { id: 'u1', status: 'cancelled' })),
		).toStrictEqual({ uploadId: 'u1' })
		expect(
			muxEventRef(event('video.upload.errored', {}, { id: 'u2', type: 'upload' })),
		).toStrictEqual({
			uploadId: 'u2',
		})
	})

	it('links asset events by asset id, and by upload id for documents still waiting on their upload', () => {
		expect(muxEventRef(event('video.asset.ready', { id: 'a1', upload_id: 'u1' }))).toStrictEqual({
			assetId: 'a1',
			uploadId: 'u1',
		})
		expect(muxEventRef(event('video.asset.errored', { id: 'a1' }))).toStrictEqual({ assetId: 'a1' })
		expect(muxEventRef(event('video.asset.updated', { id: 'a1' }))).toStrictEqual({ assetId: 'a1' })
	})

	it('links track and static rendition events by their asset', () => {
		expect(
			muxEventRef(event('video.asset.track.ready', { asset_id: 'a1', id: 't1' })),
		).toStrictEqual({
			assetId: 'a1',
		})
		expect(
			muxEventRef(
				event('video.asset.static_rendition.ready', { id: 'r1' }, { id: 'a2', type: 'asset' }),
			),
		).toStrictEqual({ assetId: 'a2' })
	})

	it('resolves deleted assets, so the document is marked missing', () => {
		expect(muxEventRef(event('video.asset.deleted', { id: 'a1' }))).toStrictEqual({ assetId: 'a1' })
	})

	it('ignores events the plugin has no use for', () => {
		expect(muxEventRef(event('video.asset.track.created', { asset_id: 'a1', id: 't1' }))).toBeNull()
		expect(
			muxEventRef(event('video.asset.static_rendition.created', { asset_id: 'a1', id: 'r1' })),
		).toBeNull()
		expect(muxEventRef(event('video.upload.created', { id: 'u1' }))).toBeNull()
		expect(muxEventRef(event('video.live_stream.active', { id: 'l1' }))).toBeNull()
		expect(muxEventRef(event('video.asset.ready', {}))).toBeNull()
		expect(muxEventRef(event('video.upload.created', {}))).toBeNull()
		expect(muxEventRef(typed<MuxWebhookEvent>({ type: 'video.asset.ready' }))).toBeNull()
	})
})
