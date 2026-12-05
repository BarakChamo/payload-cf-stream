import { describe, expect, it } from 'vitest'

import type { VideoProvider } from '../../../src/core/provider.js'
import { validateProvider } from '../../../src/core/registry.js'
import { videoOptionsFromEnv } from '../../../src/env.js'
import { IFRAME_PARAMS, videoIframeSrc } from '../../../src/frontend/source.js'
import type { VideoSource } from '../../../src/frontend/source.js'
import { bunnyOptionsFromEnv } from '../../../src/providers/bunny/env.js'
import { resolveBunnyOptions } from '../../../src/providers/bunny/options.js'
import {
	BUNNY_CAPABILITIES,
	bunnyStream,
	BunnyStreamProvider,
} from '../../../src/providers/bunny/provider.js'
import { embedUrl, iframeParams } from '../../../src/providers/bunny/urls.js'
import { defined } from '../../helpers/defined.js'

const base = { apiKey: 'k', cdnHostname: 'vz-1.b-cdn.net', libraryId: 42 }

describe('bunnyStream options', () => {
	it('fills defaults', () => {
		expect(resolveBunnyOptions(base)).toMatchObject({
			apiBaseUrl: 'https://video.bunnycdn.com',
			cdnBaseUrl: 'https://vz-1.b-cdn.net',
			embedBaseUrl: 'https://player.mediadelivery.net',
			id: 'bunny',
			label: 'Bunny Stream',
			libraryId: '42',
			playback: { iframe: { autoplay: false } },
			upload: {
				tusEndpoint: 'https://video.bunnycdn.com/tusupload',
				tusSignatureTtlSeconds: 86_400,
			},
			webhook: { toleranceSeconds: 21_600 },
		})
		expect(
			resolveBunnyOptions({ ...base, cdnHostname: 'https://video.example.com/' }).cdnBaseUrl,
		).toBe('https://video.example.com')
		expect(resolveBunnyOptions({ ...base, webhookSecret: 'ro' }).webhook.secret).toBe('ro')
	})

	it('explains misconfiguration', () => {
		expect(() => resolveBunnyOptions({ ...base, libraryId: '' })).toThrow(/libraryId.*required/u)
		expect(() => resolveBunnyOptions({ ...base, libraryId: 'abc' })).toThrow(/numeric/u)
		expect(() => resolveBunnyOptions({ ...base, apiKey: '' })).toThrow(/apiKey/u)
		expect(() => resolveBunnyOptions({ ...base, cdnHostname: '' })).toThrow(/cdnHostname/u)
		expect(() => resolveBunnyOptions({ ...base, upload: { tusSignatureTtlSeconds: 60 } })).toThrow(
			/3600/u,
		)
		expect(() => resolveBunnyOptions({ ...base, apiBaseUrl: 'not a url' })).toThrow(/apiBaseUrl/u)
	})

	it('declares capabilities that match what it implements', () => {
		const provider = bunnyStream(base)
		expect(provider).toBeInstanceOf(BunnyStreamProvider)
		expect(() => {
			validateProvider(provider)
		}).not.toThrow()
		expect(provider.capabilities).toBe(BUNNY_CAPABILITIES)
		expect(BUNNY_CAPABILITIES).toMatchObject({
			dash: false,
			downloads: { managed: 'library', types: ['default'] },
			signedPlayback: 'library',
			uploadProtocols: ['tus'],
		})
		expect((provider as VideoProvider).downloads).toBeUndefined()
	})
})

describe('bunnyOptionsFromEnv', () => {
	it('reads the BUNNY_* variables', () => {
		expect(bunnyOptionsFromEnv({})).toBeNull()
		expect(
			bunnyOptionsFromEnv({
				BUNNY_CDN_TOKEN_KEY: 'cdn',
				BUNNY_STREAM_API_KEY: 'k',
				BUNNY_STREAM_CDN_HOSTNAME: 'vz-1.b-cdn.net',
				BUNNY_STREAM_LIBRARY_ID: '42',
				BUNNY_STREAM_TOKEN_KEY: 'embed',
				BUNNY_STREAM_WEBHOOK_SECRET: 'ro',
			}),
		).toStrictEqual({
			apiKey: 'k',
			cdnHostname: 'vz-1.b-cdn.net',
			cdnTokenKey: 'cdn',
			embedTokenKey: 'embed',
			libraryId: '42',
			webhookSecret: 'ro',
		})
	})

	it('is picked up by videoOptionsFromEnv next to Cloudflare', () => {
		const options = videoOptionsFromEnv(
			{ bunny: { label: 'Bunny EU' } },
			{
				BUNNY_STREAM_API_KEY: 'k',
				BUNNY_STREAM_CDN_HOSTNAME: 'vz-1.b-cdn.net',
				BUNNY_STREAM_LIBRARY_ID: '42',
				CLOUDFLARE_ACCOUNT_ID: 'a',
				CLOUDFLARE_STREAM_API_TOKEN: 't',
			},
		)
		expect(options.providers.map((p) => p.id)).toStrictEqual(['cloudflare', 'bunny'])
		expect(defined(options.providers[1]).label).toBe('Bunny EU')
	})
})

describe('Bunny player parameters', () => {
	it('always sends autoplay explicitly', () => {
		expect(iframeParams()).toStrictEqual({ autoplay: 'false' })
		expect(
			iframeParams({
				autoplay: true,
				captions: 'en',
				loop: true,
				muted: true,
				preload: false,
				startTime: 90,
			}),
		).toStrictEqual({
			autoplay: 'true',
			captions: 'en',
			loop: 'true',
			muted: 'true',
			preload: 'false',
			t: '90s',
		})
		expect(embedUrl('https://player.mediadelivery.net', 42, 'g', { startTime: '1m30s' })).toBe(
			'https://player.mediadelivery.net/embed/42/g?autoplay=false&t=1m30s',
		)
	})

	it('maps neutral player options in IFRAME_PARAMS', () => {
		const source: VideoSource = {
			assetId: 'g',
			captions: [],
			hls: 'https://vz-1.b-cdn.net/g/playlist.m3u8',
			iframe: 'https://player.mediadelivery.net/embed/42/g?autoplay=false&token=abc&expires=1',
			poster: 'https://vz-1.b-cdn.net/g/thumbnail.jpg',
			provider: 'bunny',
			ready: true,
			signed: true,
		}
		expect(defined(IFRAME_PARAMS.bunny)({})).toMatchObject({ autoplay: 'false' })
		const url = new URL(
			videoIframeSrc(source, {
				autoplay: true,
				defaultTextTrack: 'en',
				loop: true,
				preload: 'none',
				startTime: 4,
			}),
		)
		expect(Object.fromEntries(url.searchParams)).toStrictEqual({
			autoplay: 'true',
			captions: 'en',
			expires: '1',
			loop: 'true',
			muted: 'true',
			preload: 'false',
			t: '4s',
			token: 'abc',
		})
		expect(new URL(videoIframeSrc(source, { controls: false })).searchParams.get('autoplay')).toBe(
			'false',
		)
	})
})
