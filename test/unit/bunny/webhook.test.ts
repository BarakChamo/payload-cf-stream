import { createHmac } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { bunnyStream } from '../../../src/providers/bunny/provider.js'
import {
	bunnyDateToIso,
	bunnyWebhookHeaders,
	computeBunnyWebhookSignature,
	parseBunnyDate,
	verifyBunnyWebhook,
} from '../../../src/providers/bunny/webhook.js'

const SECRET = 'read-only-key'
const body = JSON.stringify({
	EventId: 'evt-1',
	IsLiveStreamWebhook: false,
	Status: 3,
	Timestamp: new Date().toISOString().replace('Z', ''),
	VideoGuid: 'guid-1',
	VideoLibraryId: 424_242,
})

describe('verifyBunnyWebhook', () => {
	it('accepts a lowercase hex HMAC-SHA256 of the raw body with the v1 headers', () => {
		const expected = createHmac('sha256', SECRET).update(body).digest('hex')
		expect(computeBunnyWebhookSignature(SECRET, body)).toBe(expected)
		const headers = bunnyWebhookHeaders(SECRET, body)
		expect(headers).toMatchObject({
			'x-bunnystream-signature': expected,
			'x-bunnystream-signature-algorithm': 'hmac-sha256',
			'x-bunnystream-signature-version': 'v1',
		})
		expect(
			verifyBunnyWebhook({ headers: new Headers(headers), rawBody: body, secret: SECRET }),
		).toEqual({ ok: true })
		// Plain objects with any header case work too.
		const mixedCase = {
			'X-BunnyStream-Signature': expected.toUpperCase(),
			'X-BunnyStream-Signature-Algorithm': 'HMAC-SHA256',
			'X-BunnyStream-Signature-Version': 'V1',
		}
		expect(verifyBunnyWebhook({ headers: mixedCase, rawBody: body, secret: SECRET })).toEqual({
			ok: true,
		})
		// Bunny's docs: the version and algorithm headers are required.
		expect(
			verifyBunnyWebhook({
				headers: { 'X-BunnyStream-Signature': expected },
				rawBody: body,
				secret: SECRET,
			}),
		).toEqual({
			ok: false,
			reason: 'missing_header',
		})
	})

	it('rejects tampered bodies, wrong secrets and missing or unknown headers', () => {
		const headers = bunnyWebhookHeaders(SECRET, body)
		expect(verifyBunnyWebhook({ headers, rawBody: `${body} `, secret: SECRET })).toEqual({
			ok: false,
			reason: 'invalid_signature',
		})
		expect(
			verifyBunnyWebhook({
				headers,
				rawBody: body.replace('"Status":3', '"Status":5'),
				secret: SECRET,
			}).ok,
		).toBe(false)
		expect(verifyBunnyWebhook({ headers, rawBody: body, secret: 'other' })).toEqual({
			ok: false,
			reason: 'invalid_signature',
		})
		expect(verifyBunnyWebhook({ headers: {}, rawBody: body, secret: SECRET })).toEqual({
			ok: false,
			reason: 'missing_header',
		})
		expect(
			verifyBunnyWebhook({
				headers: { ...headers, 'x-bunnystream-signature-version': 'v2' },
				rawBody: body,
				secret: SECRET,
			}),
		).toEqual({ ok: false, reason: 'unsupported_version' })
		expect(
			verifyBunnyWebhook({
				headers: { ...headers, 'x-bunnystream-signature-algorithm': 'md5' },
				rawBody: body,
				secret: SECRET,
			}),
		).toEqual({ ok: false, reason: 'unsupported_algorithm' })
		expect(
			verifyBunnyWebhook({
				headers: { 'x-bunnystream-signature': 'not-hex' },
				rawBody: body,
				secret: SECRET,
			}).ok,
		).toBe(false)
	})
})

describe('Bunny dates', () => {
	it('reads timestamps without a time zone as UTC', () => {
		expect(bunnyDateToIso('2025-01-02T03:04:05')).toBe('2025-01-02T03:04:05.000Z')
		expect(bunnyDateToIso('2025-01-02T03:04:05.5Z')).toBe('2025-01-02T03:04:05.500Z')
		expect(parseBunnyDate('2025-01-02T03:04:05+01:00')).toBe(Date.UTC(2025, 0, 2, 2, 4, 5))
		expect(bunnyDateToIso('garbage')).toBeNull()
		expect(bunnyDateToIso(null)).toBeNull()
	})
})

describe('provider webhook handling', () => {
	const provider = bunnyStream({
		apiKey: 'k',
		cdnHostname: 'vz-1.b-cdn.net',
		libraryId: 424_242,
		webhookSecret: SECRET,
	})
	const handle = async (raw: string, secret = SECRET) =>
		provider.webhook!.handle({
			headers: new Headers(bunnyWebhookHeaders(secret, raw)),
			rawBody: raw,
		})
	const payload = (overrides: object = {}) =>
		JSON.stringify({
			EventId: 'e',
			Status: 3,
			Timestamp: new Date().toISOString(),
			VideoGuid: 'g',
			VideoLibraryId: 424_242,
			...overrides,
		})

	it('is only enabled with a secret', () => {
		expect(bunnyStream({ apiKey: 'k', cdnHostname: 'h', libraryId: 1 }).webhook).toBeUndefined()
		expect(
			bunnyStream({ apiKey: 'k', cdnHostname: 'h', libraryId: 1, webhook: { secret: 's' } })
				.webhook,
		).toBeDefined()
	})

	it('turns a notification into a re-fetch of the video, keyed by EventId', async () => {
		await expect(handle(payload())).resolves.toEqual({
			events: [{ eventId: 'e', ref: { assetId: 'g' } }],
			ok: true,
		})
		// No asset in the event: the core reads the current state from the API (robust to ordering).
		await expect(handle(payload({ EventId: undefined, Status: 9 }))).resolves.toEqual({
			events: [{ ref: { assetId: 'g' } }],
			ok: true,
		})
	})

	it('rejects bad signatures, bad JSON and stale events; ignores other libraries and live streams', async () => {
		await expect(handle(payload(), 'wrong')).resolves.toMatchObject({ ok: false, status: 401 })
		await expect(handle('{nope')).resolves.toMatchObject({ ok: false, status: 400 })
		await expect(handle(JSON.stringify({ Status: 3 }))).resolves.toMatchObject({
			ok: false,
			status: 400,
		})
		const old = new Date(Date.now() - 7 * 3_600_000).toISOString().replace('Z', '')
		await expect(handle(payload({ Timestamp: old }))).resolves.toMatchObject({
			ok: false,
			reason: 'stale notification',
			status: 400,
		})
		await expect(handle(payload({ VideoLibraryId: 1 }))).resolves.toEqual({ events: [], ok: true })
		await expect(handle(payload({ IsLiveStreamWebhook: true }))).resolves.toEqual({
			events: [],
			ok: true,
		})
	})

	it('can disable the age check', async () => {
		const lenient = bunnyStream({
			apiKey: 'k',
			cdnHostname: 'h',
			libraryId: 424_242,
			webhook: { secret: SECRET, toleranceSeconds: 0 },
		})
		const raw = payload({ Timestamp: '2001-01-01T00:00:00' })
		await expect(
			lenient.webhook!.handle({
				headers: new Headers(bunnyWebhookHeaders(SECRET, raw)),
				rawBody: raw,
			}),
		).resolves.toMatchObject({ ok: true })
	})
})
