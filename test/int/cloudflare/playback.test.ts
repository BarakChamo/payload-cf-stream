import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { decodeStreamToken } from '../../../src/providers/cloudflare/signing.js'
import type { VideoPlayback } from '../../../src/types.js'
/**
 * @description Cloudflare token details: self-signed JWT claims, access rules and the /token API
 * fallback.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, setupCloudflarePayload, SLUG } from '../../helpers/payload.js'
import { cleanup, json } from '../_helpers.js'

/** @description The key id of the fake's `localSigningOptions()`. */
const signingKeyId = (options: object): string => {
	if (
		!('signingKey' in options) ||
		typeof options.signingKey !== 'object' ||
		options.signingKey === null ||
		!('keyId' in options.signingKey) ||
		typeof options.signingKey.keyId !== 'string'
	) {
		throw new Error('localSigningOptions() returned no signing key')
	}
	return options.signingKey.keyId
}

/** @description Seconds from now until the token claim `exp` (NaN when it isn't a number). */
const secondsLeft = (exp: unknown) =>
	typeof exp === 'number' ? exp - Math.floor(Date.now() / 1000) : Number.NaN

describe('Cloudflare playback with a self-signing key', () => {
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
	let keyId: string

	beforeAll(async () => {
		ctx = await setupCloudflarePayload({
			pluginOptions: { playback: { expiresIn: 120 } },
			providerOptions: (fake) => {
				const signing = fake.localSigningOptions()
				keyId = signingKeyId(signing)
				return {
					...signing,
					playback: {
						accessRules: [{ action: 'allow', country: ['US'], type: 'ip.geoip.country' }],
					},
				}
			},
		})
	})

	afterAll(async () => {
		await cleanup(ctx)
	})

	it('self-signs RS256 tokens with the Cloudflare claims', async () => {
		const { assetId, doc } = await createVideoDoc(ctx, { signedPlayback: true })
		// Unsigned access is blocked
		const unsigned = await fetch(`${ctx.fake.deliveryBaseUrl}/${assetId}/manifest/video.m3u8`)
		expect(unsigned.status).toBe(401)

		const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback?expiresIn=60`, { as: 'viewer' })
		const body = await json<VideoPlayback>(res)
		const token = defined(body.token, 'token')
		const urls = defined(body.urls, 'urls')
		const { header, payload } = decodeStreamToken(token)
		expect(header.kid).toBe(keyId)
		expect(payload.sub).toBe(assetId)
		expect(payload.accessRules).toStrictEqual([
			{ action: 'allow', country: ['US'], type: 'ip.geoip.country' },
		])
		expect(secondsLeft(payload.exp)).toBeLessThanOrEqual(60)
		expect(urls.hls).toContain(`/${token}/manifest/video.m3u8`)
		expect(urls.dash).toContain(`/${token}/manifest/video.mpd`)
		const signed = await fetch(urls.hls)
		expect(signed.status).toBe(200)
	})

	it('returns Cloudflare delivery URLs for public videos', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)
		const body = await json<VideoPlayback>(res)
		expect(body.urls?.hls).toBe(`${ctx.fake.deliveryBaseUrl}/${assetId}/manifest/video.m3u8`)
		expect(body.urls?.watch).toBe(`${ctx.fake.deliveryBaseUrl}/${assetId}/watch`)
	})

	it('passes per-call access rules through getPlayback', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const { getVideo } = await import('../../../src/service.js')
		const rules = [{ action: 'block', ip: ['10.0.0.0/8'], type: 'ip.src' }]
		const playback = await getVideo(ctx.payload).getPlayback(doc, {
			providerOptions: { accessRules: rules },
		})
		const { payload } = decodeStreamToken(defined(playback.token, 'token'))
		expect(payload.accessRules).toStrictEqual(rules)
	})
})
