import { describe, expect, it } from 'vitest'

import { videoOptionsFromEnv } from '../../src/env.js'
import { resolveOptions } from '../../src/options.js'
import { CloudflareStreamProvider } from '../../src/providers/cloudflare/provider.js'
import { StubProvider } from '../helpers/stubProvider.js'

/** @description `provider`, failing the test unless it is a Cloudflare Stream provider. */
const asCloudflare = (provider: unknown): CloudflareStreamProvider => {
	if (!(provider instanceof CloudflareStreamProvider)) {
		throw new TypeError('expected a CloudflareStreamProvider')
	}
	return provider
}

const cloudflareEnv = { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_STREAM_API_TOKEN: 't' }

describe('videoOptionsFromEnv', () => {
	it('configures Cloudflare Stream from CLOUDFLARE_* variables', () => {
		const o = videoOptionsFromEnv({}, { ...cloudflareEnv, CLOUDFLARE_STREAM_WEBHOOK_SECRET: 'sec' })
		expect(o.providers).toHaveLength(1)
		expect(o.providers[0]).toBeInstanceOf(CloudflareStreamProvider)
		expect(asCloudflare(o.providers[0]).options).toMatchObject({
			accountId: 'a',
			apiToken: 't',
			webhook: { secret: 'sec' },
		})
		expect(() => resolveOptions(o)).not.toThrow()
	})

	it('reads the stats options', () => {
		expect(videoOptionsFromEnv({}, cloudflareEnv).stats).toStrictEqual({})
		expect(videoOptionsFromEnv({}, { ...cloudflareEnv, VIDEO_STATS: 'false' }).stats).toBe(false)
		const o = videoOptionsFromEnv(
			{},
			{
				...cloudflareEnv,
				VIDEO_STATS_CACHE_SECONDS: '60',
				VIDEO_STATS_DEFAULT_RANGE: '7d',
				VIDEO_STATS_PROVIDERS: 'cloudflare, mux',
			},
		)
		expect(o.stats).toStrictEqual({
			cacheSeconds: 60,
			defaultRange: '7d',
			providers: ['cloudflare', 'mux'],
		})
		// Options passed in code win.
		expect(
			videoOptionsFromEnv(
				{ stats: { cacheSeconds: 5 } },
				{ ...cloudflareEnv, VIDEO_STATS_CACHE_SECONDS: '60' },
			).stats,
		).toStrictEqual({ cacheSeconds: 5 })
		expect(videoOptionsFromEnv({ stats: false }, cloudflareEnv).stats).toBe(false)
	})

	it('configures no provider without credentials', () => {
		const o = videoOptionsFromEnv({}, {})
		expect(o.providers).toStrictEqual([])
		expect(() => resolveOptions(o)).toThrow(/`providers` is required/u)
	})

	it('maps the core variables, with the old CLOUDFLARE_STREAM_* names as fallbacks', () => {
		expect(
			videoOptionsFromEnv(
				{},
				{
					...cloudflareEnv,
					VIDEO_SIGNED_PLAYBACK: 'true',
					VIDEO_SYNC_CRON: '*/5 * * * *',
					VIDEO_TOKEN_TTL_SECONDS: '600',
				},
			),
		).toMatchObject({
			playback: { expiresIn: 600 },
			syncPendingTask: { cron: '*/5 * * * *' },
			upload: { signedPlayback: true },
		})
		expect(
			videoOptionsFromEnv(
				{},
				{
					...cloudflareEnv,
					CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS: '1',
					CLOUDFLARE_STREAM_SYNC_CRON: '* * * * *',
					CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS: '120',
				},
			),
		).toMatchObject({
			playback: { expiresIn: 120 },
			syncPendingTask: { cron: '* * * * *' },
			upload: { signedPlayback: true },
		})
		expect(
			videoOptionsFromEnv({}, { ...cloudflareEnv, VIDEO_DEFAULT_PROVIDER: 'cloudflare' })
				.defaultProvider,
		).toBe('cloudflare')
	})

	it('lets overrides win, per provider and for the plugin', () => {
		const o = videoOptionsFromEnv(
			{
				cloudflare: { upload: { directUploadMaxBytes: 1024 } },
				collection: { slug: 'clips' },
				upload: { signedPlayback: false },
			},
			{
				...cloudflareEnv,
				CLOUDFLARE_STREAM_MAX_DURATION_SECONDS: '120',
				VIDEO_SIGNED_PLAYBACK: 'yes',
			},
		)
		expect(o.upload?.signedPlayback).toBe(false)
		expect(o.collection?.slug).toBe('clips')
		expect(asCloudflare(o.providers[0]).options.upload).toMatchObject({
			directUploadMaxBytes: 1024,
			maxDurationSeconds: 120,
		})

		const stub = new StubProvider()
		expect(videoOptionsFromEnv({ providers: [stub] }, cloudflareEnv).providers).toStrictEqual([
			stub,
		])
	})

	it('reports a missing Cloudflare token clearly', () => {
		expect(() => videoOptionsFromEnv({}, { CLOUDFLARE_ACCOUNT_ID: 'a' })).toThrow(
			/`apiToken` is required/u,
		)
	})
})
