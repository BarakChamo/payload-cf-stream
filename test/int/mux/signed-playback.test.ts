import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { getVideo } from '../../../src/index.js'
/**
 * @description Mux-specific signed playback: signing by playback id swap, one token per audience,
 * signed reads and token-carrying HLS playlists.
 */
import { defined } from '../../helpers/defined.js'
import { createVideoDoc, SLUG } from '../../helpers/payload.js'
import { cleanup, json, readDoc } from '../_helpers.js'
import type { Doc } from '../_helpers.js'
import { fetchStatus, fetchText, playback, setupMuxPlayback, token } from './_mux.js'
import type { MuxContext } from './_mux.js'

let ctx: MuxContext

beforeAll(async () => {
	ctx = await setupMuxPlayback()
})

afterAll(async () => {
	await cleanup(ctx)
})

/** @description The first URI line of an HLS playlist. */
const firstUri = (playlist: string): string =>
	defined(
		playlist.split('\n').find((l) => l !== '' && !l.startsWith('#')),
		'a URI in the playlist',
	)

/** @description The first line of an HLS playlist containing `text`. */
const lineWith = (playlist: string, text: string): string =>
	defined(
		playlist.split('\n').find((l) => l.includes(text)),
		`a line with ${text}`,
	)

describe('signed playback', () => {
	it('turns signing on and off for every video by swapping the playback id (provider setting)', async () => {
		const { assetId, doc } = await createVideoDoc(ctx)
		const publicId = defined(doc.playbackId, 'the playback id')
		const open = await playback(ctx, doc.id)
		expect(open).toMatchObject({ playbackId: publicId, signed: false })
		await expect(fetchStatus(open.urls.hls)).resolves.toBe(200)

		// Editors can't sign a single video.
		const patched = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, {
			as: 'editor',
			body: { signedPlayback: true },
		})
		expect(patched.status).toBe(200)
		const unsigned = await readDoc(ctx, doc.id)
		expect(unsigned.signedPlayback).toBe(false)

		const options = ctx.provider.options
		options.signedPlayback = true
		try {
			const applied = await getVideo(ctx.payload).applySigning()
			expect(applied.updated).toBeGreaterThanOrEqual(1)
			const signedDoc = await readDoc(ctx, doc.id)
			expect(signedDoc.signedPlayback).toBe(true)
			expect(signedDoc.playbackId).not.toBe(publicId)
			expect(defined(ctx.fake.assets.get(assetId), 'the asset').playback_ids).toStrictEqual([
				{ id: signedDoc.playbackId, policy: 'signed' },
			])

			const signed = await playback(ctx, doc.id)
			expect(signed).toMatchObject({ playbackId: signedDoc.playbackId, signed: true })
			await expect(fetchStatus(signed.urls.hls)).resolves.toBe(200)
			// The old public id is gone.
			await expect(fetchStatus(open.urls.hls)).resolves.toBe(404)
			// No token.
			await expect(fetchStatus(signed.urls.hls.split('?')[0])).resolves.toBe(403)

			options.signedPlayback = false
			await getVideo(ctx.payload).applySigning()
			const reopened = await readDoc(ctx, doc.id)
			expect(reopened.playbackId).not.toBe(signedDoc.playbackId)
			const reopenedPlayback = await playback(ctx, doc.id)
			expect(reopenedPlayback.signed).toBe(false)
		} finally {
			options.signedPlayback = undefined
		}
	})

	it('signs one token per audience, for as long as the video plus a margin', async () => {
		const { doc } = await createVideoDoc(ctx, { duration: 1800, signedPlayback: true })
		const body = await playback(ctx, doc.id)
		const lifetime = Number(token(body.urls.hls).exp) - Math.floor(Date.now() / 1000)
		// CoverDuration: 1800 s × 2 + 600 s, above the 3600 s default.
		expect(lifetime).toBeGreaterThan(4100)
		expect(lifetime).toBeLessThanOrEqual(4200)
		expect(token(body.urls.hls)).toMatchObject({ aud: 'v', sub: doc.playbackId })
		expect(token(body.urls.thumbnail)).toMatchObject({ aud: 't', sub: doc.playbackId })
		expect(token(body.urls.animated)).toMatchObject({ aud: 'g', sub: doc.playbackId })
		expect(token(body.urls.iframe, 'playback-token').aud).toBe('v')
		expect(token(body.urls.iframe, 'thumbnail-token').aud).toBe('t')
		expect(token(body.urls.iframe, 'storyboard-token').aud).toBe('s')
		for (const url of [body.urls.hls, body.urls.thumbnail, body.urls.animated, body.urls.iframe]) {
			// The URL rides along so a failure names it.
			expect({ status: await fetchStatus(url), url }).toStrictEqual({ status: 200, url })
		}
		expect(body.urls.dash).toBeUndefined()
	})

	it('signs URLs on reads too (virtual playback field)', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const read = await json<Doc>(await ctx.api('GET', `/${SLUG}/${doc.id}`))
		expect(read.playback).toMatchObject({ provider: 'mux', signed: true })
		await expect(fetchStatus(read.playback?.urls?.hls)).resolves.toBe(200)
	})

	it('serves the HLS fixture through playlists that carry the token', async () => {
		const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
		const body = await playback(ctx, doc.id)
		const master = await fetchText(body.urls.hls)
		const variantUrl = new URL(firstUri(master), body.urls.hls)
		expect(variantUrl.searchParams.get('token')).toBe(
			new URL(body.urls.hls).searchParams.get('token'),
		)
		const media = await fetchText(variantUrl)
		expect(media).toMatch(/URI="init\.mp4\?token=/u)
		const segment = new URL(lineWith(media, '.m4s?'), variantUrl)
		await expect(fetchStatus(segment)).resolves.toBe(200)
		await expect(fetchStatus(new URL(segment.pathname, segment))).resolves.toBe(403)
	})
})
