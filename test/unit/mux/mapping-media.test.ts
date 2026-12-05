/**
 * @description Mux captions, audio tracks and downloads (static renditions and the deprecated
 * mp4_support).
 */
import { describe, expect, it } from 'vitest'

import {
	findStaticRendition,
	muxDownloadsToNeutral,
	muxTracksToAudio,
	muxTracksToCaptions,
	usesLegacyMp4Support,
} from '../../../src/providers/mux/mapping.js'
import { muxAsset as asset } from './_helpers.js'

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
		).toStrictEqual([
			{ generated: false, label: 'English', language: 'en', status: 'ready' },
			{ generated: true, label: 'Spanish (auto)', language: 'es', status: 'processing' },
			{ generated: false, label: null, language: 'fr', status: 'error' },
		])
		expect(muxTracksToCaptions(undefined)).toStrictEqual([])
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
		).toStrictEqual([
			{ default: false, id: 'a1', label: 'Español', language: 'es', status: 'ready' },
			{ default: false, id: 'a2', label: 'fr', language: 'fr', status: 'processing' },
			{ default: false, id: 'a3', label: 'de', language: 'de', status: 'error' },
		])
		expect(muxTracksToAudio(undefined)).toStrictEqual([])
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
		expect(muxDownloadsToNeutral(raw, (file) => `https://stream/p/${file}`)).toStrictEqual({
			audio: { percent: null, status: 'processing', url: null },
			default: { percent: 100, status: 'ready', url: 'https://stream/p/highest.mp4' },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ static_renditions: { files: [{ resolution: 'highest', status: 'skipped' }] } }),
			),
		).toStrictEqual({
			default: { percent: null, status: 'error', url: null },
		})
		expect(muxDownloadsToNeutral(asset())).toStrictEqual({})
	})
})

const url = (file: string) => `https://stream/p/${file}`

describe('assets on the deprecated mp4_support', () => {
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
		expect(muxDownloadsToNeutral(ready, url)).toStrictEqual({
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
		expect(muxDownloadsToNeutral(standard, url)).toStrictEqual({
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
		).toStrictEqual({
			audio: { percent: null, status: 'processing', url: null },
			default: { percent: null, status: 'processing', url: null },
		})
		expect(muxDownloadsToNeutral(asset({ mp4_support: 'capped-1080p' }))).toStrictEqual({
			default: { percent: null, status: 'processing', url: null },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ mp4_support: 'audio-only', static_renditions: { status: 'errored' } }),
			),
		).toStrictEqual({
			audio: { percent: null, status: 'error', url: null },
		})
		expect(
			muxDownloadsToNeutral(
				asset({ mp4_support: 'capped-1080p', static_renditions: { status: 'disabled' } }),
			),
		).toStrictEqual({})
		// Ready without an audio file (a video without sound): only what Mux lists.
		const silent = asset({
			mp4_support: 'audio-only,capped-1080p',
			static_renditions: { files: [{ name: 'capped-1080p.mp4' }], status: 'ready' },
		})
		expect(muxDownloadsToNeutral(silent, url)).toStrictEqual({
			default: { percent: 100, status: 'ready', url: 'https://stream/p/capped-1080p.mp4' },
		})
	})
})
