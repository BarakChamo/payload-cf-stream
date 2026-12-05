import { describe, expect, it, vi } from 'vitest'

import type { MuxEmbed } from '../../src/frontend/muxData.js'
import { monitorMuxData, muxDataMetadata } from '../../src/frontend/muxData.js'
import type { VideoSource } from '../../src/frontend/source.js'
import { getVideoSource } from '../../src/frontend/source.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'

const source: VideoSource = {
	assetId: 'asset1',
	captions: [],
	duration: 12.3456,
	hls: 'https://stream.mux.com/pb1.m3u8',
	id: 7,
	iframe: 'https://player.mux.com/pb1',
	muxDataEnvKey: 'env1',
	poster: 'https://image.mux.com/pb1/thumbnail.webp',
	provider: 'mux',
	ready: true,
	signed: false,
	title: 'Launch',
}

describe('muxDataMetadata', () => {
	it('describes the video for Mux Data', () => {
		expect(muxDataMetadata(source, {}, 1000)).toStrictEqual({
			env_key: 'env1',
			player_init_time: 1000,
			player_name: 'payload-video-streaming',
			video_duration: 12_346,
			video_id: '7',
			video_stream_type: 'on-demand',
			video_title: 'Launch',
		})
	})

	it('takes options, falls back to the asset id, and leaves out what it doesn’t know', () => {
		const bare: VideoSource = {
			...source,
			duration: undefined,
			id: undefined,
			muxDataEnvKey: undefined,
			title: undefined,
		}
		expect(muxDataMetadata(bare, {}, 5)).toStrictEqual({
			player_init_time: 5,
			player_name: 'payload-video-streaming',
			video_id: 'asset1',
			video_stream_type: 'on-demand',
		})
		expect(
			muxDataMetadata(source, {
				data: { custom_1: 'x', video_title: 'Override' },
				envKey: 'env2',
				playerInitTime: 9,
				playerName: 'Site',
				viewerUserId: 'anon-1',
			}),
		).toMatchObject({
			custom_1: 'x',
			env_key: 'env2',
			player_init_time: 9,
			player_name: 'Site',
			video_title: 'Override',
			viewer_user_id: 'anon-1',
		})
	})
})

describe('monitorMuxData', () => {
	it('monitors the element, with hls.js when given, and stops it', () => {
		const monitor = vi.fn<MuxEmbed['monitor']>()
		const destroy = vi.fn<() => void>()
		const video = typed<HTMLMediaElement>({ mux: { destroy } })

		class Hls {
			public readonly name = 'hls.js'
		}
		const hls = new Hls()
		const stop = monitorMuxData({ monitor, utils: { now: () => 42 } }, video, source, { hls, Hls })
		const data: unknown = expect.objectContaining({
			env_key: 'env1',
			player_init_time: 42,
			video_id: '7',
		})
		expect(monitor).toHaveBeenCalledWith(video, {
			data,
			debug: false,
			Hls,
			hlsjs: hls,
		})
		stop()
		expect(destroy).toHaveBeenCalledTimes(1)
	})

	it('monitors a native player without hls.js options, and stopping is safe without a monitor', () => {
		const monitor = vi.fn<MuxEmbed['monitor']>()
		const video = typed<HTMLMediaElement>({})
		const stop = monitorMuxData({ monitor }, video, source, { debug: true })
		const anyData: unknown = expect.any(Object)
		expect(defined(monitor.mock.calls[0], 'monitor call')[1]).toStrictEqual({
			data: anyData,
			debug: true,
		})
		expect(() => {
			stop()
		}).not.toThrow()
		const destroyMonitor = vi.fn<NonNullable<MuxEmbed['destroyMonitor']>>()
		monitorMuxData({ destroyMonitor, monitor }, video, source)()
		expect(destroyMonitor).toHaveBeenCalledWith(video)
	})
})

describe('getVideoSource', () => {
	it('carries the Mux Data environment key from playback', () => {
		const playback = {
			assetId: 'asset1',
			muxDataEnvKey: 'env1',
			provider: 'mux',
			readyToStream: true,
			signed: false,
			signedPlayback: false,
			status: 'ready' as const,
			urls: { hls: source.hls, iframe: source.iframe, thumbnail: source.poster },
		}
		expect(getVideoSource({ playback })?.muxDataEnvKey).toBe('env1')
		expect(
			getVideoSource({ playback: { ...playback, muxDataEnvKey: undefined } }),
		).not.toHaveProperty('muxDataEnvKey')
	})
})
