import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { WatermarkSpec } from '../../../src/core/provider.js'
import { muxOverlayInput } from '../../../src/providers/mux/mapping.js'
import { muxVideo } from '../../../src/providers/mux/provider.js'
import type { MuxVideoProvider } from '../../../src/providers/mux/provider.js'
import { FakeMux } from '../../../src/testing/mux.js'

const SPEC: WatermarkSpec = {
	imageUrl: 'https://example.com/logo.png',
	margin: 4,
	name: 'Brand',
	opacity: 75,
	position: 'bottom-left',
	scale: 20,
}

describe('muxOverlayInput', () => {
	it('maps a neutral watermark to an overlay input (percentages, alignments)', () => {
		expect(muxOverlayInput(SPEC)).toEqual({
			overlay_settings: {
				horizontal_align: 'left',
				horizontal_margin: '4%',
				opacity: '75%',
				vertical_align: 'bottom',
				vertical_margin: '4%',
				width: '20%',
			},
			url: SPEC.imageUrl,
		})
		expect(
			muxOverlayInput({ ...SPEC, margin: 7.5, position: 'center' }).overlay_settings,
		).toMatchObject({
			horizontal_align: 'center',
			horizontal_margin: '0%',
			vertical_align: 'middle',
		})
		expect(
			muxOverlayInput({ ...SPEC, opacity: 120, position: 'top-right', scale: 12.345 })
				.overlay_settings,
		).toMatchObject({
			horizontal_align: 'right',
			opacity: '100%',
			vertical_align: 'top',
			width: '12.35%',
		})
	})
})

describe('Mux overlays against the fake', () => {
	let fake: FakeMux
	let mux: MuxVideoProvider

	beforeAll(async () => {
		fake = await new FakeMux({ autoProcess: false }).start()
	})

	afterAll(async () => {
		await fake.stop()
	})
	beforeEach(() => {
		fake.reset()
		mux = muxVideo(fake.providerOptions)
	})

	const settings = { signedPlayback: false, title: 'Clip', watermark: SPEC }

	it('declares overlay watermarks, without profiles', () => {
		expect(mux.capabilities.watermarks).toBe('overlay')
		expect((mux as { watermarks?: unknown }).watermarks).toBeUndefined()
	})

	it('puts the overlay in the upload’s new asset settings, and the asset gets it', async () => {
		const upload = await mux.createDirectUpload({ ...settings, size: 10 })
		expect(fake.uploads.get(upload.ref.uploadId!)!.new_asset_settings!.inputs).toEqual([
			muxOverlayInput(SPEC),
		])
		const { assetId } = fake.simulateUpload(upload.ref)
		expect(fake.overlays.get(assetId)).toEqual([muxOverlayInput(SPEC)])
	})

	it('adds the overlay after the video input of an import', async () => {
		const asset = await mux.importFromUrl({ ...settings, url: 'https://example.com/v.mp4' })
		expect(fake.overlays.get(asset.assetId)).toEqual([muxOverlayInput(SPEC)])
		const plain = await mux.importFromUrl({
			signedPlayback: false,
			title: 'Plain',
			url: 'https://example.com/v.mp4',
		})
		expect(fake.overlays.has(plain.assetId)).toBe(false)
	})

	it('sends nothing for no watermark, and the fake refuses invalid overlays like Mux', async () => {
		const upload = await mux.createDirectUpload({
			signedPlayback: false,
			size: 10,
			title: 'None',
			watermark: null,
		})
		expect(fake.uploads.get(upload.ref.uploadId!)!.new_asset_settings!.inputs).toBeUndefined()
		const res = await fetch(`${fake.url}/video/v1/assets`, {
			body: JSON.stringify({
				inputs: [
					{ url: 'https://example.com/v.mp4' },
					{ overlay_settings: { width: 'wide' }, url: SPEC.imageUrl },
				],
			}),
			headers: {
				authorization: `Basic ${Buffer.from(`${fake.tokenId}:${fake.tokenSecret}`).toString('base64')}`,
				'content-type': 'application/json',
			},
			method: 'POST',
		})
		expect(res.status).toBe(400)
	})
})
