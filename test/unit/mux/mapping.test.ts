import { describe, expect, it } from 'vitest'

import {
	currentPlaybackId,
	findStaticRendition,
	isSignedAsset,
	MUX_ASSET_STATUS_MAP,
	MUX_UPLOAD_STATUS_MAP,
	muxAssetStatus,
	muxAssetToNeutral,
	muxDownloadsToNeutral,
	muxTracksToAudio,
	muxTracksToCaptions,
	muxUploadError,
	usesLegacyMp4Support,
} from '../../../src/providers/mux/mapping.js'
import type { MuxAsset } from '../../../src/providers/mux/types.js'
import { MUX_ASSET_STATUSES, MUX_UPLOAD_STATUSES } from '../../../src/providers/mux/types.js'

const asset = (partial: Partial<MuxAsset> = {}): MuxAsset => ({
	id: 'a1',
	status: 'ready',
	...partial,
})

describe('status mapping', () => {
	it('maps every Mux asset and upload state to a neutral status', () => {
		expect(Object.keys(MUX_ASSET_STATUS_MAP).sort()).toEqual([...MUX_ASSET_STATUSES].sort())
		expect(Object.keys(MUX_UPLOAD_STATUS_MAP).sort()).toEqual([...MUX_UPLOAD_STATUSES].sort())
		expect(MUX_ASSET_STATUS_MAP).toEqual({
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
		).toEqual({ code: 'invalid_input', message: 'Not a video' })
		expect(muxUploadError({ status: 'errored' })).toEqual({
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
		expect(muxAssetToNeutral(raw)).toEqual({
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
		expect(muxAssetToNeutral(asset({ status: 'errored' })).error).toEqual({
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

describe('captions and downloads', () => {
	it('lists subtitle text tracks as captions', () => {
		expect(
			muxTracksToCaptions([
				{ id: 'v', type: 'video' },
				{
					id: 't1',
					language_code: 'en',
					name: 'English',
					status: 'ready',
					text_source: 'uploaded',
					text_type: 'subtitles',
					type: 'text',
				},
				{
					id: 't2',
					language_code: 'es',
					name: 'Spanish (auto)',
					status: 'preparing',
					text_source: 'generated_vod',
					text_type: 'subtitles',
					type: 'text',
				},
				{ id: 't3', language_code: 'fr', status: 'errored', type: 'text' },
				{ id: 't4', language_code: 'de', status: 'deleted', type: 'text' },
				{ id: 't5', language_code: 'en', text_type: 'chapters', type: 'text' },
			]),
		).toEqual([
			{ generated: false, label: 'English', language: 'en', status: 'ready' },
			{ generated: true, label: 'Spanish (auto)', language: 'es', status: 'processing' },
			{ generated: false, label: null, language: 'fr', status: 'error' },
		])
		expect(muxTracksToCaptions(undefined)).toEqual([])
	})

	it('lists alternate audio tracks, without the primary one', () => {
		expect(
			muxTracksToAudio([
				{ id: 'v', type: 'video' },
				{
					id: 'p',
					language_code: 'en',
					name: 'English',
					primary: true,
					status: 'ready',
					type: 'audio',
				},
				{ id: 'a1', language_code: 'es', name: 'Español', status: 'ready', type: 'audio' },
				{ id: 'a2', language_code: 'fr', status: 'preparing', type: 'audio' },
				{ id: 'a3', language_code: 'de', status: 'errored', type: 'audio' },
				{ id: 'a4', language_code: 'it', status: 'deleted', type: 'audio' },
				{ id: 't', language_code: 'en', status: 'ready', text_type: 'subtitles', type: 'text' },
			]),
		).toEqual([
			{ default: false, id: 'a1', label: 'Español', language: 'es', status: 'ready' },
			{ default: false, id: 'a2', label: 'fr', language: 'fr', status: 'processing' },
			{ default: false, id: 'a3', label: 'de', language: 'de', status: 'error' },
		])
		expect(muxTracksToAudio(undefined)).toEqual([])
	})

	it('maps static renditions to downloads', () => {
		const raw = asset({
			static_renditions: {
				files: [
					{ id: 'r1', name: 'highest.mp4', resolution: 'highest', status: 'ready' },
					{ id: 'r2', name: 'audio.m4a', resolution: 'audio-only', status: 'preparing' },
				],
			},
		})
		expect(muxDownloadsToNeutral(raw, (file) => `https://stream/p/${file}`)).toEqual({
			audio: { percent: null, status: 'processing', url: null },
			default: { percent: 100, status: 'ready', url: 'https://stream/p/highest.mp4' },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ static_renditions: { files: [{ resolution: 'highest', status: 'skipped' }] } }),
			),
		).toEqual({
			default: { percent: null, status: 'error', url: null },
		})
		expect(muxDownloadsToNeutral(asset())).toEqual({})
	})
})

describe('assets on the deprecated mp4_support', () => {
	const url = (file: string) => `https://stream/p/${file}`

	it('detects them (mp4_support set to anything but none)', () => {
		expect(usesLegacyMp4Support(asset())).toBe(false)
		expect(usesLegacyMp4Support(asset({ mp4_support: 'none' }))).toBe(false)
		expect(usesLegacyMp4Support(asset({ mp4_support: 'capped-1080p' }))).toBe(true)
	})

	it('reads the files from the aggregate static_renditions.status (files have no status or id)', () => {
		const ready = asset({
			mp4_support: 'audio-only,capped-1080p',
			static_renditions: {
				files: [
					{ ext: 'm4a', name: 'audio.m4a' },
					{ ext: 'mp4', name: 'capped-1080p.mp4' },
				],
				status: 'ready',
			},
		})
		expect(muxDownloadsToNeutral(ready, url)).toEqual({
			audio: { percent: 100, status: 'ready', url: 'https://stream/p/audio.m4a' },
			default: { percent: 100, status: 'ready', url: 'https://stream/p/capped-1080p.mp4' },
		})
		expect(findStaticRendition(ready, 'default')?.name).toBe('capped-1080p.mp4')
	})

	it('picks the best of the standard files', () => {
		const standard = asset({
			mp4_support: 'standard',
			static_renditions: {
				files: [{ name: 'low.mp4' }, { name: 'medium.mp4' }, { name: 'high.mp4' }],
				status: 'ready',
			},
		})
		expect(muxDownloadsToNeutral(standard, url)).toEqual({
			default: { percent: 100, status: 'ready', url: 'https://stream/p/high.mp4' },
		})
		const small = asset({
			mp4_support: 'standard',
			static_renditions: { files: [{ name: 'low.mp4' }], status: 'ready' },
		})
		expect(findStaticRendition(small, 'default')?.name).toBe('low.mp4')
	})

	it('shows the requested files as processing or failed before Mux lists them, and nothing when disabled', () => {
		expect(
			muxDownloadsToNeutral(
				asset({
					mp4_support: 'audio-only,capped-1080p',
					static_renditions: { status: 'preparing' },
				}),
			),
		).toEqual({
			audio: { percent: null, status: 'processing', url: null },
			default: { percent: null, status: 'processing', url: null },
		})
		expect(muxDownloadsToNeutral(asset({ mp4_support: 'capped-1080p' }))).toEqual({
			default: { percent: null, status: 'processing', url: null },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ mp4_support: 'audio-only', static_renditions: { status: 'errored' } }),
			),
		).toEqual({
			audio: { percent: null, status: 'error', url: null },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ mp4_support: 'capped-1080p', static_renditions: { status: 'disabled' } }),
			),
		).toEqual({})
		// Ready without an audio file (a video without sound): only what Mux lists.
		const silent = asset({
			mp4_support: 'audio-only,capped-1080p',
			static_renditions: { files: [{ name: 'capped-1080p.mp4' }], status: 'ready' },
		})
		expect(muxDownloadsToNeutral(silent, url)).toEqual({
			default: { percent: 100, status: 'ready', url: 'https://stream/p/capped-1080p.mp4' },
		})
	})
})
