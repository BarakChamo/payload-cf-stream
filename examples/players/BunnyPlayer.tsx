'use client'

import { VideoFrame, VideoIframe, videoIframeSrc } from 'payload-video-streaming/react'
import type { VideoPlayerProps } from 'payload-video-streaming/react'
/**
 * @description Bunny Stream's own player (the iframe at player.mediadelivery.net), controlled from
 * your page with player.js (`npm install player.js`), which Bunny's player implements: play, pause,
 * seek, mute and events such as `play`, `ended` and `timeupdate`. Checked against a real Bunny
 * library. <Video video={post.heroVideo} player={BunnyPlayer} /> To react to playback, wrap it in
 * your own Client Component: const TrackedPlayer = (props: VideoPlayerProps) => ( <BunnyPlayer
 * {...props} onReady={(player) => player.on('ended', () => track('video_complete'))} /> ) You don't
 * need this component to _show_ Bunny's player: leaving `player` out renders the same iframe with
 * the editor's options (autoplay, muted, loop, start time, captions) and no JavaScript. Use it when
 * the page needs to drive the player or listen to it. Videos from other providers fall back to
 * their own iframe player.
 */
import type { Player } from 'player.js'
import { useEffect, useRef } from 'react'

export type BunnyPlayerProps = {
	/** @description Called once Bunny's player is ready to take commands. */
	onReady?: (player: Player) => void
} & VideoPlayerProps

/** @description Loads player.js only in the browser, only when a Bunny video renders. */
const loadPlayerJs = async () => import('player.js')

export function BunnyPlayer({ className, onReady, options, source, title }: BunnyPlayerProps) {
	const ref = useRef<HTMLIFrameElement>(null)
	const onReadyRef = useRef(onReady)
	useEffect(() => {
		onReadyRef.current = onReady
	})

	const src = videoIframeSrc(source, options)

	useEffect(() => {
		const iframe = ref.current
		let player: Player | undefined
		let cancelled = false
		if (iframe && source.provider === 'bunny') {
			// Player.js only connects if the Player exists before Bunny's player announces itself, which it
			// does once, as soon as it loads. So load player.js first, then point the iframe at the video
			// and create the Player in the same tick: the iframe can't load before this code finishes.
			void loadPlayerJs().then(({ default: playerjs }) => {
				if (cancelled) {
					return
				}
				iframe.src = src
				const created = new playerjs.Player(iframe)
				player = created
				created.on('ready', () => {
					onReadyRef.current?.(created)
				})
			})
		}
		return () => {
			cancelled = true
			player?.off('ready')
		}
	}, [source.provider, src])

	if (source.provider !== 'bunny') {
		return <VideoIframe className={className} options={options} source={source} title={title} />
	}
	return (
		<VideoFrame className={className} options={options} source={source}>
			{/* oxlint-disable-next-line react/iframe-missing-sandbox -- the provider's player needs scripts, same-origin storage, fullscreen and popups, like the plugin's own VideoIframe */}
			<iframe
				allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen"
				allowFullScreen
				// `src` is set once player.js is listening (see above)
				ref={ref}
				style={{ border: 0, height: '100%', inset: 0, position: 'absolute', width: '100%' }}
				title={title}
			/>
		</VideoFrame>
	)
}
