'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { text } from './playerOptions.js'
import type { VideoSource } from './source.js'
import { getVideoSource, isVideoSourceExpired, videoDocId } from './source.js'

export interface UseVideoSourceOptions {
	/** @description Payload's REST API base path. Default `/api`. */
	apiBase?: string
	/** @description Slug of the videos collection if you changed it. Default `videos`. */
	collectionSlug?: string
	/**
	 * @description Custom fetch (e.g. to add headers). Requests use `credentials: 'include'` by
	 * default.
	 */
	fetch?: typeof fetch
}

export interface UseVideoSourceResult {
	error: Error | null
	loading: boolean
	/** @description Fetches fresh URLs (and a fresh token for private videos). */
	refresh: () => Promise<void>
	source: null | VideoSource
}

/**
 * @description Reads a video document (and, for private videos the server didn't sign, its playback
 * token) from the REST API.
 */
const fetchVideoSource = async (doFetch: typeof fetch, base: string): Promise<VideoSource> => {
	const docRes = await doFetch(`${base}?depth=0`, { credentials: 'include' })
	if (!docRes.ok) {
		throw new Error(
			docRes.status === 404 ? 'Video not found' : `Could not load video (${docRes.status})`,
		)
	}
	const doc: unknown = await docRes.json()
	let next = getVideoSource(doc)
	if (!next || isVideoSourceExpired(next)) {
		// Private video without server-side signing: ask the playback endpoint for a token.
		const playbackRes = await doFetch(`${base}/playback`, { credentials: 'include' })
		if (!playbackRes.ok) {
			throw new Error(
				playbackRes.status === 403
					? 'You may not watch this video'
					: `Could not load playback (${playbackRes.status})`,
			)
		}
		const playback: unknown = await playbackRes.json()
		next = getVideoSource({
			...(typeof doc === 'object' && doc !== null ? doc : {}),
			playback,
		})
	}
	if (!next) {
		throw new Error('This video has no playback URLs yet')
	}
	return next
}

const toError = (error: unknown): Error =>
	error instanceof Error ? error : new Error(String(error))

/**
 * @description Resolves a video relationship value (a populated document, or just its id) into a
 * {@link VideoSource} in the browser.
 *
 * - Populated documents with playback URLs are used as-is, without a request.
 * - Ids, and private videos whose URLs weren't signed on the server, are fetched from the REST API
 *   with the visitor's session, so `access.read` and `access.playback` apply.
 * - Expired tokens are refreshed when the page becomes visible again. Tokens are signed to outlast
 *   the video, so a playing video never needs a new URL.
 */
export const useVideoSource = (
	video: unknown,
	options: UseVideoSourceOptions = {},
): UseVideoSourceResult => {
	const { apiBase = '/api', collectionSlug = 'videos' } = options
	const fetchRef = useRef(options.fetch)
	useEffect(() => {
		fetchRef.current = options.fetch
	}, [options.fetch])
	const initial = useMemo(() => getVideoSource(video), [video])
	const id = videoDocId(video)
	// A fetched source belongs to the video value it was fetched for; a new value starts over.
	const [fetched, setFetched] = useState<null | { for: null | VideoSource; source: VideoSource }>(
		null,
	)
	const [error, setError] = useState<Error | null>(null)
	const [loading, setLoading] = useState(false)
	const inFlight = useRef(false)

	const source = fetched?.for === initial ? fetched.source : initial

	/** @description Fetches the source; state changes only when the request settles. */
	const load = useCallback(async () => {
		if (id === null) {
			return
		}
		const doFetch = fetchRef.current ?? fetch
		const base = `${apiBase.replace(/\/$/u, '')}/${collectionSlug}/${encodeURIComponent(String(id))}`
		inFlight.current = true
		await fetchVideoSource(doFetch, base)
			.then(
				(next) => {
					setFetched({ for: initial, source: next })
					setError(null)
				},
				(error_: unknown) => {
					setError(toError(error_))
				},
			)
			.finally(() => {
				inFlight.current = false
				setLoading(false)
			})
	}, [apiBase, collectionSlug, id, initial])

	const refresh = useCallback(async () => {
		if (id === null) {
			return
		}
		setLoading(true)
		await load()
	}, [id, load])

	const needsFetch = id !== null && (!source || isVideoSourceExpired(source))

	useEffect(() => {
		if (needsFetch && !inFlight.current && !error) {
			void load()
		}
	}, [error, load, needsFetch])

	useEffect(() => {
		// Removing a listener that was never added is a no-op, so every run returns the same cleanup.
		const doc = typeof document === 'undefined' ? undefined : document
		const onVisible = () => {
			if (source && document.visibilityState === 'visible' && isVideoSourceExpired(source)) {
				void refresh()
			}
		}
		if (text(source?.expiresAt) !== undefined) {
			doc?.addEventListener('visibilitychange', onVisible)
		}
		return () => {
			doc?.removeEventListener('visibilitychange', onVisible)
		}
	}, [refresh, source])

	return {
		error,
		loading: loading || (needsFetch && !error),
		refresh,
		source: source && !isVideoSourceExpired(source, 0) ? source : null,
	}
}
