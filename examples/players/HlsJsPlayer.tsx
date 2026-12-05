'use client'

/**
 * @description Any player is just a component that receives `{ source, options, title }`. This one
 * uses hls.js (`npm install hls.js`) and falls back to native HLS in Safari and on iOS. <Video
 * video={post.heroVideo} player={HlsJsPlayer} /> <VideoBlock block={block} player={HlsJsPlayer} />
 * videoJSXConverters({ player: HlsJsPlayer })
 */
import type Hls from 'hls.js'
import type { VideoPlayerProps } from 'payload-video-streaming/react'
import { useEffect, useRef } from 'react'

import { StoryboardSeekBar } from './StoryboardSeekBar.js'

/** @description Loads hls.js only in the browser, only when a player renders. */
const loadHlsJs = async () => import('hls.js')

export function HlsJsPlayer({ className, options, source, title }: VideoPlayerProps) {
	const ref = useRef<HTMLVideoElement>(null)

	useEffect(() => {
		const video = ref.current
		let hls: Hls | undefined
		let cancelled = false
		const playNatively = (el: HTMLVideoElement) => {
			// Safari and iOS without Media Source Extensions play HLS themselves.
			el.src = source.hls
			const startTime = options.startTime
			if (startTime !== undefined && startTime !== 0) {
				el.addEventListener(
					'loadedmetadata',
					() => {
						el.currentTime = startTime
					},
					{ once: true },
				)
			}
		}
		if (video) {
			// Prefer hls.js wherever Media Source Extensions exist: recent Chrome also answers yes to
			// canPlayType(HLS), but hls.js gives the same adaptive playback and captions in every browser.
			if ('MediaSource' in globalThis || 'ManagedMediaSource' in globalThis) {
				void loadHlsJs().then(({ default: HlsJs }) => {
					if (cancelled) {
						return
					}
					if (!HlsJs.isSupported()) {
						playNatively(video)
						return
					}
					hls = new HlsJs({ startPosition: options.startTime ?? -1 })
					hls.loadSource(source.hls)
					hls.attachMedia(video)
				})
			} else {
				playNatively(video)
			}
		}
		return () => {
			cancelled = true
			hls?.destroy()
		}
	}, [options.startTime, source.hls])

	return (
		<div>
			{/* oxlint-disable-next-line jsx-a11y/media-has-caption -- captions are tracks in the HLS manifest, not <track> files */}
			<video
				aria-label={title}
				autoPlay={options.autoplay}
				className={className}
				controls={options.controls !== false}
				data-player="hls.js"
				loop={options.loop}
				// Browsers only autoplay muted videos.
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
			{/* Seek previews, when the video has a storyboard and the player shows controls. */}
			{source.storyboard !== undefined && source.storyboard !== '' && options.controls !== false ? (
				<StoryboardSeekBar storyboard={source.storyboard} videoRef={ref} />
			) : null}
		</div>
	)
}
