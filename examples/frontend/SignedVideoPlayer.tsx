'use client'

/**
 * Client-side player for private videos when you don't configure a `signingKey`: fetches a
 * short-lived token from the plugin's playback endpoint (with the visitor's session cookie) and
 * refreshes it shortly before it expires.
 */
import { useEffect, useState } from 'react'

import type { CFStreamPlayback } from 'payload-cf-stream'

export const SignedVideoPlayer = ({ videoId, apiBase = '/api' }: { apiBase?: string; videoId: number | string }) => {
  const [playback, setPlayback] = useState<CFStreamPlayback | null>(null)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    const load = async () => {
      const res = await fetch(`${apiBase}/cf-stream-videos/${videoId}/playback?expiresIn=900`, { credentials: 'include' })
      if (!res.ok) {
        setError(res.status === 403 || res.status === 404 ? 'You do not have access to this video.' : 'Could not load the video.')
        return
      }
      const data = (await res.json()) as CFStreamPlayback
      if (cancelled) {
        return
      }
      setPlayback(data)
      if (data.expiresAt) {
        // Refresh a minute before the token expires (only matters for new page loads / seeks).
        const ms = new Date(data.expiresAt).getTime() - Date.now() - 60_000
        timer = setTimeout(() => void load(), Math.max(ms, 30_000))
      }
    }
    void load()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [apiBase, videoId])

  if (error) {
    return <p role="alert">{error}</p>
  }
  if (!playback?.urls) {
    return <div style={{ aspectRatio: '16 / 9', background: '#111' }} />
  }
  return (
    <iframe
      allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
      allowFullScreen
      src={playback.urls.iframe}
      style={{ aspectRatio: '16 / 9', border: 0, width: '100%' }}
      title="Video"
    />
  )
}
