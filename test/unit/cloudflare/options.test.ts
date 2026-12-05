import { describe, expect, it, vi } from 'vitest'

import { validateProvider } from '../../../src/core/registry.js'
import { cloudflareOptionsFromEnv } from '../../../src/providers/cloudflare/env.js'
import {
	audioTrackToNeutral,
	cloudflareStatus,
	pctToSeconds,
	secondsToPct,
	videoToAsset,
} from '../../../src/providers/cloudflare/mapping.js'
import { resolveCloudflareOptions } from '../../../src/providers/cloudflare/options.js'
import {
	CLOUDFLARE_CAPABILITIES,
	cloudflareStream,
} from '../../../src/providers/cloudflare/provider.js'
import { defined } from '../../helpers/defined.js'

const base = { accountId: 'acc', apiToken: 'tok' }

const withFetch = (fetchImpl: typeof fetch, extra = {}) =>
	cloudflareStream({ ...base, fetch: fetchImpl, ...extra })
const ok = (result: unknown) => Response.json({ errors: [], result, success: true })

describe('resolveCloudflareOptions', () => {
	it('fills sensible defaults', () => {
		expect(resolveCloudflareOptions(base)).toMatchObject({
			id: 'cloudflare',
			label: 'Cloudflare Stream',
			upload: {
				allowedOrigins: [],
				directUploadMaxBytes: 200 * 1024 * 1024,
				expiryMinutes: 360,
				maxDurationSeconds: 3600,
				tusChunkSize: 50 * 1024 * 1024,
			},
			webhook: { toleranceSeconds: 300 },
		})
	})

	it('requires credentials', () => {
		expect(() => cloudflareStream({ ...base, accountId: '' })).toThrow(
			/cloudflareStream: `accountId` is required/u,
		)
		expect(() => cloudflareStream({ ...base, apiToken: '' })).toThrow(/`apiToken` is required/u)
	})

	it.each([
		[{ upload: { maxDurationSeconds: 0 } }, /maxDurationSeconds/u],
		[{ upload: { maxDurationSeconds: 36_001 } }, /maxDurationSeconds/u],
		[{ upload: { directUploadMaxBytes: 300 * 1024 * 1024 } }, /directUploadMaxBytes/u],
		[{ signingKey: { keyId: '' } }, /keyId/u],
		[{ signingKey: { keyId: 'k' } }, /pem.*jwk/u],
		[{ upload: { scheduledDeletionDays: 0 } }, /scheduledDeletionDays/u],
		[{ upload: { scheduledDeletionDays: 29 } }, /scheduledDeletionDays/u],
		[{ upload: { scheduledDeletionDays: 1097 } }, /scheduledDeletionDays/u],
		[{ apiBaseUrl: 'not a url' }, /apiBaseUrl/u],
		[{ deliveryBaseUrl: '/relative' }, /deliveryBaseUrl/u],
		[
			{
				playback: {
					accessRules: Array.from({ length: 6 }, () => ({ action: 'allow', type: 'any' })),
				},
			},
			/5 rules/u,
		],
	])('rejects invalid option %#', (extra, error) => {
		expect(() => resolveCloudflareOptions({ ...base, ...(extra as object) })).toThrow(error)
	})

	it('normalises tus chunk size and delivery URL', () => {
		const o = resolveCloudflareOptions({
			...base,
			deliveryBaseUrl: 'https://video.example.com/',
			upload: { tusChunkSize: 7 * 1024 * 1024 + 1 },
		})
		expect(o.upload.tusChunkSize % (256 * 1024)).toBe(0)
		expect(o.deliveryBaseUrl).toBe('https://video.example.com')
	})

	it('is a valid provider whose capabilities match what it implements', () => {
		const provider = cloudflareStream(base)
		expect(() => {
			validateProvider(provider)
		}).not.toThrow()
		expect(provider.capabilities).toBe(CLOUDFLARE_CAPABILITIES)
		expect(provider.webhook).toBeUndefined()
		expect(cloudflareStream({ ...base, webhook: { secret: 's' } }).webhook).toBeDefined()
		expect(cloudflareStream({ ...base, id: 'cloudflare-eu' }).id).toBe('cloudflare-eu')
	})
})

describe('cloudflareOptionsFromEnv', () => {
	it('maps environment variables to options', () => {
		const o = cloudflareOptionsFromEnv({
			CLOUDFLARE_ACCOUNT_ID: 'a',
			CLOUDFLARE_STREAM_ALLOWED_ORIGINS: 'example.com, *.example.com',
			CLOUDFLARE_STREAM_API_BASE_URL: 'https://proxy.example.com/client/v4',
			CLOUDFLARE_STREAM_API_TOKEN: 't',
			CLOUDFLARE_STREAM_CUSTOMER_CODE: 'abc',
			CLOUDFLARE_STREAM_DELIVERY_BASE_URL: 'https://video.example.com',
			CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES: '1048576',
			CLOUDFLARE_STREAM_MAX_DURATION_SECONDS: '120',
			CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'kid',
			CLOUDFLARE_STREAM_SIGNING_KEY_PEM: 'pem',
			CLOUDFLARE_STREAM_WATERMARK_UID: 'wm',
			CLOUDFLARE_STREAM_WEBHOOK_SECRET: 'sec',
		})
		expect(o).toStrictEqual({
			accountId: 'a',
			apiBaseUrl: 'https://proxy.example.com/client/v4',
			apiToken: 't',
			customerCode: 'abc',
			deliveryBaseUrl: 'https://video.example.com',
			signingKey: { keyId: 'kid', pem: 'pem' },
			upload: {
				allowedOrigins: ['example.com', '*.example.com'],
				directUploadMaxBytes: 1_048_576,
				maxDurationSeconds: 120,
				watermarkUID: 'wm',
			},
			webhook: { secret: 'sec' },
		})
		expect(() => resolveCloudflareOptions(defined(o))).not.toThrow()
	})

	it('falls back to CLOUDFLARE_API_TOKEN and returns null without an account id', () => {
		expect(
			cloudflareOptionsFromEnv({ CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 'generic' }),
		).toStrictEqual({ accountId: 'a', apiToken: 'generic' })
		expect(cloudflareOptionsFromEnv({ CLOUDFLARE_STREAM_API_TOKEN: 't' })).toBeNull()
	})
})

describe('mapping', () => {
	it('maps audio tracks: queued is processing', () => {
		expect(audioTrackToNeutral({ label: 'Dub', status: 'queued', uid: 'a' })).toStrictEqual({
			default: false,
			id: 'a',
			label: 'Dub',
			status: 'processing',
		})
		expect(
			audioTrackToNeutral({ default: true, label: 'Dub', status: 'ready', uid: 'a' }),
		).toMatchObject({ default: true, status: 'ready' })
		expect(audioTrackToNeutral({ label: 'Dub', status: 'error', uid: 'a' }).status).toBe('error')
	})

	it('maps a Cloudflare video, ignoring -1 placeholders', () => {
		const asset = videoToAsset({
			duration: -1,
			input: { height: -1, width: -1 },
			readyToStream: false,
			status: { pctComplete: '42.5', state: 'inprogress' },
			uid: 'u',
		})
		expect(asset).toMatchObject({
			assetId: 'u',
			duration: null,
			height: null,
			progress: 42.5,
			status: 'processing',
			thumbnailTime: null,
			width: null,
		})
	})

	it('maps every Cloudflare state to a neutral status', () => {
		expect(
			[
				'pendingupload',
				'downloading',
				'queued',
				'inprogress',
				'live-inprogress',
				'ready',
				'error',
				'bogus',
				null,
			].map((status) => cloudflareStatus(status)),
		).toStrictEqual([
			'waiting',
			'queued',
			'queued',
			'processing',
			'processing',
			'ready',
			'error',
			'queued',
			'queued',
		])
	})

	it('maps a ready video, the poster position (seconds) and the title', () => {
		const asset = videoToAsset({
			duration: 10,
			input: { height: 720, width: 1280 },
			meta: { name: 'Intro' },
			readyToStream: true,
			requireSignedURLs: true,
			status: { pctComplete: '0', state: 'ready' },
			thumbnailTimestampPct: 0.25,
			uid: 'u',
		})
		expect(asset).toMatchObject({
			progress: 100,
			readyToStream: true,
			signedPlayback: true,
			status: 'ready',
			thumbnailTime: 2.5,
			title: 'Intro',
		})
	})

	it('converts poster positions between seconds and fractions', () => {
		expect(pctToSeconds(0.5, 9)).toBe(4.5)
		expect(pctToSeconds(0.5, null)).toBeNull()
		expect(secondsToPct(3, 12)).toBe(0.25)
		expect(secondsToPct(30, 12)).toBe(1)
		expect(secondsToPct(3, -1)).toBeNull()
	})
})

describe('customer code discovery', () => {
	it('prefers deliveryBaseUrl, then customerCode', async () => {
		const f = vi.fn<typeof fetch>()
		await expect(
			withFetch(f, {
				customerCode: 'cc',
				deliveryBaseUrl: 'https://v.example.com',
			}).getCustomerCode(),
		).resolves.toBe('https://v.example.com')
		await expect(withFetch(f, { customerCode: 'cc' }).getCustomerCode()).resolves.toBe('cc')
		expect(f).not.toHaveBeenCalled()
	})

	it('learns it from stored payloads, then the API, and caches it', async () => {
		const f = vi.fn<typeof fetch>(async () =>
			ok([{ preview: 'https://customer-zzz9.cloudflarestream.com/u/watch', uid: 'u' }]),
		)
		const p = withFetch(f)
		await expect(
			p.getCustomerCode({
				assetId: 'x',
				providerData: {
					playback: { hls: 'https://customer-abc1.cloudflarestream.com/x/manifest/video.m3u8' },
				},
			}),
		).resolves.toBe('abc1')
		expect(f).not.toHaveBeenCalled()

		const p2 = withFetch(f)
		await expect(p2.getCustomerCode()).resolves.toBe('zzz9')
		await expect(p2.getCustomerCode()).resolves.toBe('zzz9')
		expect(f).toHaveBeenCalledTimes(1)
	})

	it('throws a helpful error when it cannot be discovered', async () => {
		const p = withFetch(async () => ok([]))
		await expect(p.getCustomerCode()).rejects.toThrow(/customerCode/u)
	})
})
