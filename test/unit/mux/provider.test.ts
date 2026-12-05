import { describe, expect, it } from 'vitest'

import { videoOptionsFromEnv } from '../../../src/env.js'
import { getVideoSource, IFRAME_PARAMS, videoIframeSrc } from '../../../src/frontend/source.js'
import { muxOptionsFromEnv } from '../../../src/providers/mux/env.js'
import {
	MUX_DEFAULT_CHUNK_SIZE,
	normalizeMuxChunkSize,
	resolveMuxOptions,
} from '../../../src/providers/mux/options.js'
import {
	metaToPassthrough,
	muxVideo,
	MuxVideoProvider,
} from '../../../src/providers/mux/provider.js'
import { defined } from '../../helpers/defined.js'
import { instanceOf } from './_helpers.js'

const creds = { tokenId: 'id', tokenSecret: 'secret' }

describe('muxVideo options', () => {
	it('fills defaults', () => {
		const o = resolveMuxOptions(creds)
		expect(o).toMatchObject({
			delivery: {
				image: 'https://image.mux.com',
				player: 'https://player.mux.com',
				stream: 'https://stream.mux.com',
			},
			id: 'mux',
			label: 'Mux',
			upload: { chunkSize: MUX_DEFAULT_CHUNK_SIZE, test: false, timeoutSeconds: 3600 },
			webhook: { toleranceSeconds: 300 },
		})
		expect(new MuxVideoProvider(creds).webhook).toBeUndefined()
		expect(muxVideo({ ...creds, webhook: { secret: 's' } }).webhook).toBeDefined()
	})

	it('reports misconfiguration clearly', () => {
		expect(() => resolveMuxOptions({ tokenId: '', tokenSecret: 's' })).toThrow(
			/`tokenId` is required/u,
		)
		expect(() => resolveMuxOptions({ tokenId: 'i', tokenSecret: '' })).toThrow(
			/`tokenSecret` is required/u,
		)
		expect(() =>
			resolveMuxOptions({ ...creds, signingKey: { keyId: '', privateKey: 'x' } }),
		).toThrow(/MUX_SIGNING_KEY_ID/u)
		expect(() =>
			resolveMuxOptions({ ...creds, signingKey: { keyId: 'k', privateKey: '' } }),
		).toThrow(/MUX_SIGNING_KEY_PRIVATE/u)
		expect(() => resolveMuxOptions({ ...creds, apiBaseUrl: 'nope' })).toThrow(/apiBaseUrl/u)
		expect(() => resolveMuxOptions({ ...creds, delivery: { stream: 'nope' } })).toThrow(
			/delivery.stream/u,
		)
		expect(() => resolveMuxOptions({ ...creds, upload: { timeoutSeconds: 10 } })).toThrow(
			/timeoutSeconds/u,
		)
		expect(() => resolveMuxOptions({ ...creds, upload: { chunkSize: -1 } })).toThrow(/chunkSize/u)
	})

	it('rounds chunk sizes to 256 KiB multiples', () => {
		expect(normalizeMuxChunkSize(1)).toBe(256 * 1024)
		expect(normalizeMuxChunkSize(5 * 1024 * 1024 + 7)).toBe(5 * 1024 * 1024)
	})

	it('stores meta as JSON passthrough, within 255 characters', () => {
		expect(metaToPassthrough(undefined)).toBeUndefined()
		expect(metaToPassthrough({})).toBeUndefined()
		expect(metaToPassthrough({ campaign: 'launch' })).toBe('{"campaign":"launch"}')
		expect(() => metaToPassthrough({ big: 'x'.repeat(300) })).toThrow(/255/u)
	})
})

describe('environment variables', () => {
	it('reads Mux’s documented names', () => {
		expect(muxOptionsFromEnv({})).toBeNull()
		expect(
			muxOptionsFromEnv({
				MUX_SIGNING_KEY_ID: 'kid',
				MUX_SIGNING_KEY_PRIVATE: 'pem',
				MUX_TEST_ASSETS: 'true',
				MUX_TOKEN_ID: 'id',
				MUX_TOKEN_SECRET: 'secret',
				MUX_VIDEO_QUALITY: 'plus',
				MUX_WEBHOOK_SECRET: 'wh',
			}),
		).toStrictEqual({
			signingKey: { keyId: 'kid', privateKey: 'pem' },
			tokenId: 'id',
			tokenSecret: 'secret',
			upload: { test: true, videoQuality: 'plus' },
			webhook: { secret: 'wh' },
		})
		expect(
			muxOptionsFromEnv({ MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's', MUX_VIDEO_QUALITY: 'ultra' }),
		).not.toHaveProperty('upload')
		expect(
			muxOptionsFromEnv({ MUX_DATA_ENV_KEY: 'env1', MUX_TOKEN_ID: 'id', MUX_TOKEN_SECRET: 's' }),
		).toMatchObject({ data: { envKey: 'env1' } })
	})

	it('configures Mux in videoOptionsFromEnv, next to Cloudflare', () => {
		const o = videoOptionsFromEnv(
			{ mux: { upload: { corsOrigin: 'https://cms.example.com' } } },
			{
				CLOUDFLARE_ACCOUNT_ID: 'a',
				CLOUDFLARE_STREAM_API_TOKEN: 't',
				MUX_TOKEN_ID: 'id',
				MUX_TOKEN_SECRET: 's',
				MUX_UPLOAD_TIMEOUT_SECONDS: '600',
			},
		)
		expect(o.providers.map((p) => p.id)).toStrictEqual(['cloudflare', 'mux'])
		expect(instanceOf(o.providers[1], MuxVideoProvider).options.upload).toMatchObject({
			corsOrigin: 'https://cms.example.com',
			timeoutSeconds: 600,
		})
		expect(() => videoOptionsFromEnv({}, { MUX_TOKEN_ID: 'id' })).toThrow(
			/`tokenSecret` is required/u,
		)
	})
})

describe('player.mux.com options', () => {
	const source = defined(
		getVideoSource({
			assetId: 'a1',
			provider: 'mux',
			readyToStream: true,
			signed: true,
			urls: {
				hls: 'https://stream.mux.com/pb.m3u8?token=v',
				iframe: 'https://player.mux.com/pb?playback-token=v&thumbnail-token=t',
				thumbnail: 'https://image.mux.com/pb/thumbnail.jpg?token=t',
			},
		}),
		'video source',
	)

	it('maps the player options to player.mux.com parameters, keeping the tokens', () => {
		const url = new URL(
			videoIframeSrc(source, {
				autoplay: true,
				controls: false,
				loop: true,
				poster: 'https://x/p.jpg',
				preload: 'none',
				startTime: 12,
			}),
		)
		expect(Object.fromEntries(url.searchParams)).toStrictEqual({
			autoplay: 'true',
			controls: 'false',
			loop: 'true',
			muted: 'true',
			'playback-token': 'v',
			poster: 'https://x/p.jpg',
			preload: 'none',
			'start-time': '12',
			'thumbnail-token': 't',
		})
	})

	it('adds nothing by default', () => {
		expect(videoIframeSrc(source)).toBe(source.iframe)
		expect(defined(IFRAME_PARAMS.mux, 'mux iframe params')({ muted: true })).toMatchObject({
			autoplay: undefined,
			muted: 'true',
		})
	})
})
