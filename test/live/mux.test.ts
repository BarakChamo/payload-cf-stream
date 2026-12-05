/**
 * @description Live tests against a real Mux environment (MUX_TOKEN_ID + MUX_TOKEN_SECRET; a token
 * with Mux Video read/write, plus System write unless MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE
 * are set). Skipped automatically without credentials. Every asset is a Mux _test_ asset (free,
 * deleted by Mux after 24 hours) tagged with meta.creator_id=payload-video-streaming-test, and
 * everything the suite creates is deleted in teardown (`npm run cleanup:live:mux` is a safety
 * net). Audio tracks, the plugin end to end and watermarks are in mux-media.test.ts.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { beforeAll, describe, expect, it } from 'vitest'

import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { defined } from '../helpers/defined.js'
import { CREATOR, isSet, readFixture } from './live.shared.js'
import type { Fixture } from './live.shared.js'
import { enabled, pollMux, useLiveMux } from './mux.shared.js'

/**
 * @description A public WebVTT file Mux can fetch (the plugin's own caption URLs need a public
 * server).
 */
const PUBLIC_VTT = process.env.VIDEO_LIVE_VTT_URL

describe.skipIf(!enabled)('live Mux', () => {
	const live = useLiveMux()
	let large: Fixture
	let readyAssetId: string

	beforeAll(async () => {
		large = await readFixture('sample-4s-large.mp4')
	})

	it('uploads through a direct upload URL in Content-Range chunks, then resolves the asset', async () => {
		const { mux } = live
		const upload = await mux.createDirectUpload({
			creator: CREATOR,
			signedPlayback: false,
			size: large.length,
			title: 'live chunked',
		})
		const uploadId = defined(upload.ref.uploadId, 'uploadId')
		live.uploads.add(uploadId)
		expect(upload.protocol).toBe('put-chunked')
		if (upload.protocol !== 'put-chunked') {
			return
		}
		await new ChunkedUpload({
			chunkSize: 256 * 1024,
			file: new Blob([large]),
			url: upload.url,
		}).start()
		let resolved = await mux.resolveUpload(uploadId)
		for (let i = 0; i < 40 && !isSet(resolved?.assetId); i += 1) {
			await sleep(3000)
			resolved = await mux.resolveUpload(uploadId)
		}
		expect(isSet(resolved?.assetId)).toBe(true)
		const assetId = defined(resolved?.assetId, 'assetId')
		live.assets.add(assetId)
		const asset = await live.waitReady(assetId)
		expect(asset).toMatchObject({
			meta: { creator_id: CREATOR, title: 'live chunked' },
			upload_id: upload.ref.uploadId,
		})
		readyAssetId = asset.id
	})

	it('plays public videos, then only with tokens once signing is switched on', async () => {
		const { mux } = live
		const neutral = defined(await mux.getAsset({ assetId: readyAssetId }), 'asset')
		const open = await mux.playback(
			{ assetId: readyAssetId, playbackId: neutral.playbackId, signedPlayback: false },
			{ allowNetwork: false, expiresIn: 600, sign: true },
		)
		const openUrls = defined(open.urls, 'public playback URLs')
		await expect(pollMux(openUrls.hls, [200])).resolves.toBe(200)
		await expect(pollMux(openUrls.thumbnail, [200])).resolves.toBe(200)

		const signed = defined(
			await mux.updateAsset({ assetId: readyAssetId }, { signedPlayback: true }),
			'updated asset',
		)
		expect(signed.signedPlayback).toBe(true)
		expect(signed.playbackId).not.toBe(neutral.playbackId)
		const result = await mux.playback(
			{ assetId: readyAssetId, playbackId: signed.playbackId, signedPlayback: true },
			{ allowNetwork: false, expiresIn: 600, sign: true },
		)
		const urls = defined(result.urls, 'signed playback URLs')
		for (const url of [urls.hls, urls.thumbnail, defined(urls.animated, 'animated URL')]) {
			await expect(pollMux(url, [200])).resolves.toBe(200)
		}
		const bareHls = defined(urls.hls.split('?')[0], 'HLS URL without a query')
		await expect(pollMux(bareHls, [403])).resolves.toBe(403)
		// The thumbnail token is refused for the stream (one audience per token).
		const thumbToken = String(new URL(urls.thumbnail).searchParams.get('token'))
		await expect(pollMux(`${bareHls}?token=${thumbToken}`, [403])).resolves.toBe(403)
		// The old public playback id is gone.
		await expect(pollMux(openUrls.hls, [404, 412, 403])).resolves.not.toBe(200)
	})

	it('creates and removes static renditions', async () => {
		const { mux } = live
		await mux.downloads.create({ assetId: readyAssetId }, 'default')
		let downloads = await mux.downloads.list({ assetId: readyAssetId })
		for (let i = 0; i < 60 && downloads.default?.status !== 'ready'; i += 1) {
			await sleep(5000)
			downloads = await mux.downloads.list({ assetId: readyAssetId })
		}
		expect(downloads.default?.status).toBe('ready')
		await mux.downloads.remove({ assetId: readyAssetId }, 'default')
		const after = await mux.downloads.list({ assetId: readyAssetId })
		expect(after.default).toBeUndefined()
	})

	it.skipIf(!isSet(PUBLIC_VTT))('adds a caption track from a URL and deletes it', async () => {
		const { mux } = live
		const vttUrl = defined(PUBLIC_VTT, 'VIDEO_LIVE_VTT_URL')
		const track = await mux.captions.upload?.({ assetId: readyAssetId }, 'en', '', {
			publicUrl: async () => vttUrl,
		})
		expect(track).toMatchObject({ language: 'en' })
		let captions = await mux.captions.list({ assetId: readyAssetId })
		for (let i = 0; i < 40 && captions[0]?.status !== 'ready'; i += 1) {
			await sleep(3000)
			captions = await mux.captions.list({ assetId: readyAssetId })
		}
		expect(captions).toMatchObject([{ language: 'en', status: 'ready' }])
		await mux.captions.remove({ assetId: readyAssetId }, 'en')
	})

	it('lists assets page by page and finds the test asset', async () => {
		const wanted = readyAssetId
		let cursor: string | undefined
		let found = false
		for (let page = 0; page < 20 && !found; page += 1) {
			const result = await live.mux.listAssets({ creator: CREATOR, cursor })
			found = result.assets.some((a) => a.assetId === wanted)
			if (!isSet(result.next)) {
				break
			}
			cursor = result.next
		}
		expect(found).toBe(true)
	})
})
