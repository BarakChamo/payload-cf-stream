import { describe, expect, it } from 'vitest'

import {
	currentPlaybackId,
	isSignedAsset,
	MUX_ASSET_STATUS_MAP,
	MUX_UPLOAD_STATUS_MAP,
	muxAssetStatus,
	muxAssetToNeutral,
	muxUploadError,
} from '../../../src/providers/mux/mapping.js'
import { MUX_ASSET_STATUSES, MUX_UPLOAD_STATUSES } from '../../../src/providers/mux/types.js'
import { muxAsset as asset } from './_helpers.js'

describe('status mapping', () => {
	it('maps every Mux asset and upload state to a neutral status', () => {
		expect(Object.keys(MUX_ASSET_STATUS_MAP).toSorted()).toStrictEqual(
			[...MUX_ASSET_STATUSES].toSorted(),
		)
		expect(Object.keys(MUX_UPLOAD_STATUS_MAP).toSorted()).toStrictEqual(
			[...MUX_UPLOAD_STATUSES].toSorted(),
		)
		expect(MUX_ASSET_STATUS_MAP).toStrictEqual({
			errored: 'error',
			preparing: 'processing',
			ready: 'ready',
		})
		expect(MUX_UPLOAD_STATUS_MAP).toMatchObject({
			cancelled: 'error',
			errored: 'error',
			timed_out: 'error',
			waiting: 'waiting',
		})
		expect(muxAssetStatus('something-new')).toBe('processing')
		expect(muxAssetStatus(undefined)).toBe('processing')
	})

	it('explains uploads that will never become an asset', () => {
		expect(muxUploadError({ status: 'waiting' })).toBeNull()
		expect(muxUploadError({ status: 'asset_created' })).toBeNull()
		expect(muxUploadError({ status: 'cancelled' })).toMatchObject({ code: 'upload_cancelled' })
		expect(muxUploadError({ status: 'timed_out' })).toMatchObject({ code: 'upload_timed_out' })
		expect(
			muxUploadError({
				error: { message: 'Not a video', type: 'invalid_input' },
				status: 'errored',
			}),
		).toStrictEqual({ code: 'invalid_input', message: 'Not a video' })
		expect(muxUploadError({ status: 'errored' })).toStrictEqual({
			code: 'upload_errored',
			message: 'The upload failed',
		})
	})
})

describe('muxAssetToNeutral', () => {
	it('maps a ready asset', () => {
		const raw = asset({
			created_at: '1700000000',
			duration: 12.5,
			meta: { creator_id: 'user-1', title: 'Launch' },
			playback_ids: [{ id: 'pub1', policy: 'public' }],
			progress: { progress: 100, state: 'completed' },
			thumbnail_time: 2,
			tracks: [
				{ id: 'v', max_height: 1080, max_width: 1920, type: 'video' },
				{ id: 'au', type: 'audio' },
			],
			upload_id: 'up1',
		})
		expect(muxAssetToNeutral(raw)).toStrictEqual({
			assetId: 'a1',
			createdAt: '2023-11-14T22:13:20.000Z',
			creator: 'user-1',
			duration: 12.5,
			error: { code: null, message: null },
			height: 1080,
			playbackId: 'pub1',
			progress: 100,
			providerData: raw,
			readyToStream: true,
			signedPlayback: false,
			status: 'ready',
			thumbnailTime: 2,
			title: 'Launch',
			uploadId: 'up1',
			width: 1920,
		})
	})

	it('reports progress only while Mux measures it', () => {
		expect(
			muxAssetToNeutral(
				asset({ progress: { progress: 0, state: 'ingesting' }, status: 'preparing' }),
			).progress,
		).toBeNull()
		expect(
			muxAssetToNeutral(
				asset({ progress: { progress: 42.5, state: 'transcoding' }, status: 'preparing' }),
			).progress,
		).toBe(42.5)
		expect(
			muxAssetToNeutral(
				asset({ progress: { progress: 70, state: 'optimizing' }, status: 'preparing' }),
			).progress,
		).toBe(70)
		expect(muxAssetToNeutral(asset({ status: 'preparing' }))).toMatchObject({
			progress: null,
			readyToStream: false,
			status: 'processing',
		})
	})

	it('maps errors', () => {
		const errored = muxAssetToNeutral(
			asset({
				errors: { messages: ['Not a video', 'No streams'], type: 'invalid_input' },
				status: 'errored',
			}),
		)
		expect(errored).toMatchObject({
			error: { code: 'invalid_input', message: 'Not a video; No streams' },
			status: 'error',
		})
		expect(muxAssetToNeutral(asset({ status: 'errored' })).error).toStrictEqual({
			code: 'errored',
			message: 'Mux could not process the video',
		})
	})

	it('leaves out what Mux does not report', () => {
		const neutral = muxAssetToNeutral(asset({ duration: 0 }))
		expect(neutral).toMatchObject({
			createdAt: null,
			duration: null,
			height: null,
			playbackId: null,
			thumbnailTime: null,
			title: null,
			width: null,
		})
		expect(neutral.size).toBeUndefined()
		expect(neutral.allowedOrigins).toBeUndefined()
	})
})

describe('playback policy', () => {
	it('is signed only when there is a signed playback id and no public one', () => {
		expect(isSignedAsset(asset({ playback_ids: [{ id: 's', policy: 'signed' }] }))).toBe(true)
		expect(
			isSignedAsset(
				asset({
					playback_ids: [
						{ id: 's', policy: 'signed' },
						{ id: 'p', policy: 'public' },
					],
				}),
			),
		).toBe(false)
		expect(isSignedAsset(asset({ playback_ids: [] }))).toBe(false)
		expect(isSignedAsset(asset({ playback_ids: [{ id: 'd', policy: 'drm' }] }))).toBe(false)
	})

	it('picks the playback id of the current policy', () => {
		expect(
			currentPlaybackId(
				asset({
					playback_ids: [
						{ id: 's', policy: 'signed' },
						{ id: 'p', policy: 'public' },
					],
				}),
			),
		).toBe('p')
		expect(
			currentPlaybackId(
				asset({
					playback_ids: [
						{ id: 'd', policy: 'drm' },
						{ id: 's', policy: 'signed' },
					],
				}),
			),
		).toBe('s')
		expect(currentPlaybackId(asset())).toBeNull()
	})
})
