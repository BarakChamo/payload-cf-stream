// Mux-embed ships its types without pointing to them in package.json; this reference loads them.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../../node_modules/mux-embed/dist/types/mux-embed.d.ts" />
'use client'

/**
 * @description The hls.js player with Mux Data (`npm install hls.js mux-embed`): plays are reported
 * to Mux Data, so they show up in the plugin's viewing stats for Mux videos
 * (`getVideo(payload).stats()`, the admin panel). Set the Mux provider's `data.envKey`
 * (MUX_DATA_ENV_KEY) or pass `envKey` to report plays of other providers' videos to your Mux Data
 * environment. <Video video={post.heroVideo} player={MuxDataHlsJsPlayer} />
 */
import type Hls from 'hls.js'
import mux from 'mux-embed'
import type { VideoPlayerProps } from 'payload-video-streaming/react'
import { monitorMuxData } from 'payload-video-streaming/react'
import { useEffect, useRef } from 'react'

/** @description Loads hls.js only in the browser, only when a player renders. */
const loadHlsJs = async () => import('hls.js')

export function MuxDataHlsJsPlayer({ className, options, source, title }: VideoPlayerProps) {
	const ref = useRef<HTMLVideoElement>(null)

	useEffect(() => {
		const video = ref.current
		let hls: Hls | undefined
		let stopMonitoring: (() => void) | undefined
		let cancelled = false
		if (video) {
			const playerInitTime = mux.utils.now()
			if ('MediaSource' in globalThis || 'ManagedMediaSource' in globalThis) {
				void loadHlsJs().then(({ default: HlsJs }) => {
					if (cancelled) {
						return
					}
					hls = new HlsJs({ startPosition: options.startTime ?? -1 })
					hls.loadSource(source.hls)
					hls.attachMedia(video)
					stopMonitoring = monitorMuxData(mux, video, source, { Hls: HlsJs, hls, playerInitTime })
				})
			} else {
				// Safari and iOS without Media Source Extensions play HLS themselves.
				video.src = source.hls
				stopMonitoring = monitorMuxData(mux, video, source, { playerInitTime })
			}
		}
		return () => {
			cancelled = true
			stopMonitoring?.()
			hls?.destroy()
		}
	}, [options.startTime, source])

	return (
		// oxlint-disable-next-line jsx-a11y/media-has-caption -- captions are tracks in the HLS manifest, not <track> files
		<video
			aria-label={title}
			autoPlay={options.autoplay}
			className={className}
			controls={options.controls !== false}
			data-player="hls.js+mux-data"
			loop={options.loop}
			muted={options.muted === true || options.autoplay}
			playsInline
			poster={options.poster ?? source.poster}
			preload={options.preload}
			ref={ref}
			style={{
				aspectRatio:
					(source.width ?? 0) > 0 && (source.height ?? 0) > 0
						? `${source.width} / ${source.height}`
						: '16 / 9',
				background: '#000',
				width: '100%',
			}}
		/>
	)
}
