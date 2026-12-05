'use client'

import React, { useEffect, useRef } from 'react'

/** @description Hls.js, loaded on demand (only browsers without native HLS need it). */
const loadHls = async () => import('hls.js')

/** @description Plays `src` in `video`: natively, or through hls.js. Returns the teardown. */
const attachHls = (video: HTMLVideoElement, src: string): (() => void) => {
	let destroy: (() => void) | undefined
	let cancelled = false
	const mse =
		typeof window !== 'undefined' &&
		('MediaSource' in globalThis || 'ManagedMediaSource' in globalThis)
	if (!mse && video.canPlayType('application/vnd.apple.mpegurl')) {
		video.src = src
	} else {
		void loadHls().then(({ default: Hls }) => {
			if (cancelled) {
				return
			}
			if (!Hls.isSupported()) {
				video.src = src
				return
			}
			const hls = new Hls({ capLevelToPlayerSize: true })
			hls.loadSource(src)
			hls.attachMedia(video)
			destroy = () => {
				hls.destroy()
			}
		})
	}
	return () => {
		cancelled = true
		destroy?.()
	}
}

/** @description The video element of {@link ScrubVideo}. */
function ScrubVideoElement(
	{ onTime, poster, src }: { onTime: (seconds: number) => void; poster?: string; src: string },
	forwarded: React.ForwardedRef<HTMLVideoElement>,
): React.JSX.Element {
	const ref = useRef<HTMLVideoElement | null>(null)
	useEffect(() => {
		const video = ref.current
		const detach = video ? attachHls(video, src) : undefined
		return () => {
			detach?.()
		}
	}, [src])
	return (
		<video
			controls
			data-testid="poster-video"
			muted
			onSeeked={(e) => {
				onTime(e.currentTarget.currentTime)
			}}
			onTimeUpdate={(e) => {
				onTime(e.currentTarget.currentTime)
			}}
			playsInline
			poster={poster}
			preload="metadata"
			ref={(el) => {
				ref.current = el
				if (typeof forwarded === 'function') {
					forwarded(el)
				} else if (forwarded) {
					forwarded.current = el
				}
			}}
			className="pvs-media"
		/>
	)
}

/**
 * @description A video element playing HLS: natively where supported, otherwise with hls.js (loaded
 * on demand).
 */
export const ScrubVideo = React.forwardRef(ScrubVideoElement)
ScrubVideo.displayName = 'ScrubVideo'
