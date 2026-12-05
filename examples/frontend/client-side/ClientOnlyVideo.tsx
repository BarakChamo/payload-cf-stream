'use client'

/**
 * @description Playing a video in a client-only app (a Vite SPA, a React Native web view, a widget
 * on another site): fetch the playback source from the plugin's REST API with `useVideoSource`,
 * then hand it to any player. The browser's session cookie applies, so signed videos get a token
 * only for visitors `access.playback` allows. <ClientOnlyVideo id="65f…"
 * apiBase="https://cms.example.com/api" /> From another origin, allow it in Payload's `cors` (and
 * `csrf`) config.
 */
import { useVideoSource, VideoPlaceholder } from 'payload-video-streaming/react'

import { HlsJsPlayer } from '../../players/HlsJsPlayer.js'

export function ClientOnlyVideo({
	apiBase = '/api',
	id,
}: {
	apiBase?: string
	id: number | string
}) {
	// Re-fetches automatically shortly before a signed token expires.
	const { error, source } = useVideoSource(id, { apiBase })
	if (error) {
		return <VideoPlaceholder label={error.message} options={{}} source={null} />
	}
	if (source?.ready !== true) {
		return (
			<VideoPlaceholder
				label={source ? 'Still processing…' : 'Loading…'}
				options={{}}
				source={source}
			/>
		)
	}
	return (
		<HlsJsPlayer options={{ controls: true }} source={source} title={source.title ?? 'Video'} />
	)
}
