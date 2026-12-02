'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { StreamSource } from './source.js'

import { getStreamSource, isStreamSourceExpired, streamVideoId } from './source.js'

export type UseStreamSourceOptions = {
  /** Payload's REST API base path. Default `/api`. */
  apiBase?: string
  /** Slug of the videos collection if you changed it. Default `cf-stream-videos`. */
  collectionSlug?: string
  /** Custom fetch (e.g. to add headers). Requests use `credentials: 'include'` by default. */
  fetch?: typeof fetch
}

export type UseStreamSourceResult = {
  error: Error | null
  loading: boolean
  /** Fetches fresh URLs (and a fresh token for private videos). */
  refresh: () => Promise<void>
  source: null | StreamSource
}

/**
 * Resolves a video relationship value (a populated document, or just its id) into a
 * {@link StreamSource} in the browser.
 *
 * - Populated documents with playback URLs are used as-is, without a request.
 * - Ids, and private videos whose URLs weren't signed on the server, are fetched from the REST API
 *   with the visitor's session, so `access.read` and `access.playback` apply.
 * - Expired tokens are refreshed when the page becomes visible again. Tokens are signed to outlast
 *   the video, so a playing video never needs a new URL.
 */
export const useStreamSource = (video: unknown, options: UseStreamSourceOptions = {}): UseStreamSourceResult => {
  const { apiBase = '/api', collectionSlug = 'cf-stream-videos' } = options
  const fetchRef = useRef(options.fetch)
  fetchRef.current = options.fetch
  const initial = useMemo(() => getStreamSource(video), [video])
  const id = streamVideoId(video)
  const [fetched, setFetched] = useState<null | StreamSource>(null)
  const [error, setError] = useState<Error | null>(null)
  const [loading, setLoading] = useState(false)

  const source = fetched ?? initial

  const refresh = useCallback(async () => {
    if (id === null) {
      return
    }
    const doFetch = fetchRef.current ?? fetch
    const base = `${apiBase.replace(/\/$/, '')}/${collectionSlug}/${encodeURIComponent(String(id))}`
    setLoading(true)
    try {
      const docRes = await doFetch(`${base}?depth=0`, { credentials: 'include' })
      if (!docRes.ok) {
        throw new Error(docRes.status === 404 ? 'Video not found' : `Could not load video (${docRes.status})`)
      }
      const doc = (await docRes.json()) as Record<string, unknown>
      let next = getStreamSource(doc)
      if (!next || isStreamSourceExpired(next)) {
        // Private video without server-side signing: ask the playback endpoint for a token.
        const playbackRes = await doFetch(`${base}/playback`, { credentials: 'include' })
        if (!playbackRes.ok) {
          throw new Error(playbackRes.status === 403 ? 'You may not watch this video' : `Could not load playback (${playbackRes.status})`)
        }
        next = getStreamSource({ ...doc, playback: await playbackRes.json() })
      }
      if (!next) {
        throw new Error('This video has no playback URLs yet')
      }
      setFetched(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err : new Error(String(err)))
    } finally {
      setLoading(false)
    }
  }, [apiBase, collectionSlug, id])

  const needsFetch = id !== null && (!source || isStreamSourceExpired(source))

  useEffect(() => {
    setFetched(null)
  }, [initial])

  useEffect(() => {
    if (needsFetch && !loading && !error) {
      void refresh()
    }
  }, [error, loading, needsFetch, refresh])

  useEffect(() => {
    if (!source?.expiresAt || typeof document === 'undefined') {
      return
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible' && isStreamSourceExpired(source)) {
        void refresh()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh, source])

  return { error, loading: loading || (needsFetch && !error), refresh, source: source && !isStreamSourceExpired(source, 0) ? source : null }
}
