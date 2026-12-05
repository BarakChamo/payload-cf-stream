import { describe, expect, it } from 'vitest'

import { resolveOptions } from '../../src/options.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import { resolveBunnyOptions } from '../../src/providers/bunny/options.js'
import { bunnyStream } from '../../src/providers/bunny/provider.js'
import { cloudflareOptionsFromEnv } from '../../src/providers/cloudflare/env.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { muxOptionsFromEnv } from '../../src/providers/mux/env.js'
import { resolveMuxOptions } from '../../src/providers/mux/options.js'
import { muxVideo } from '../../src/providers/mux/provider.js'
import { VideoService } from '../../src/service.js'

const cf = { accountId: 'a', apiToken: 't' }
const mux = { tokenId: 'i', tokenSecret: 's' }
const bunny = { apiKey: 'k', cdnHostname: 'vz-1.b-cdn.net', libraryId: '1' }

describe('signedPlayback: one setting per provider', () => {
	it('is provider-wide on every built-in provider', () => {
		for (const provider of [cloudflareStream(cf), muxVideo(mux), bunnyStream(bunny)]) {
			expect(provider.capabilities.signedPlayback).toBe('library')
		}
	})

	it('reads each provider option, unset meaning the plugin default', () => {
		expect(cloudflareStream({ ...cf, signedPlayback: true }).signsPlayback).toBe(true)
		expect(cloudflareStream(cf).signsPlayback).toBeUndefined()
		expect(muxVideo({ ...mux, signedPlayback: false }).signsPlayback).toBe(false)
	})

	it('needs a signing key on Mux, and token keys on Bunny', () => {
		expect(() => resolveMuxOptions({ ...mux, signedPlayback: true })).toThrow(
			/needs a `signingKey`/u,
		)
		expect(() =>
			resolveMuxOptions({
				...mux,
				signedPlayback: true,
				signingKey: { keyId: 'k', privateKey: 'p' },
			}),
		).not.toThrow()
		expect(() => resolveBunnyOptions({ ...bunny, signedPlayback: true })).toThrow(/token keys/u)
		// Bunny: on by default when a token key is set (the library uses token authentication), and can be turned off.
		expect(bunnyStream({ ...bunny, cdnTokenKey: 'x' }).signsPlayback).toBe(true)
		expect(bunnyStream({ ...bunny, cdnTokenKey: 'x', signedPlayback: false }).signsPlayback).toBe(
			false,
		)
		expect(bunnyStream(bunny).signsPlayback).toBe(false)
	})

	it('reads the setting from the environment', () => {
		expect(
			cloudflareOptionsFromEnv({
				CLOUDFLARE_ACCOUNT_ID: 'a',
				CLOUDFLARE_STREAM_API_TOKEN: 't',
				CLOUDFLARE_STREAM_SIGNED_PLAYBACK: 'true',
			})?.signedPlayback,
		).toBe(true)
		expect(
			muxOptionsFromEnv({ MUX_SIGNED_PLAYBACK: '0', MUX_TOKEN_ID: 'i', MUX_TOKEN_SECRET: 's' })
				?.signedPlayback,
		).toBe(false)
		expect(
			bunnyOptionsFromEnv({ BUNNY_STREAM_LIBRARY_ID: '1', BUNNY_STREAM_SIGNED_PLAYBACK: 'yes' })
				?.signedPlayback,
		).toBe(true)
		expect(
			cloudflareOptionsFromEnv({ CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_STREAM_API_TOKEN: 't' })
				?.signedPlayback,
		).toBeUndefined()
	})

	it("uses the provider's setting, then the plugin's upload.signedPlayback", () => {
		const unset = cloudflareStream(cf)
		const off = cloudflareStream({ ...cf, id: 'cf-off', signedPlayback: false })
		const service = new VideoService(
			resolveOptions({ providers: [unset, off], upload: { signedPlayback: true } }),
		)
		expect(service.signedFor(unset)).toBe(true)
		expect(service.signedFor(off)).toBe(false)
		// A request can't change it.
		expect(service.signedFor(off, true)).toBe(false)
	})
})
