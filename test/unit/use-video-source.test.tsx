// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { UseStreamSourceResult } from '../../src/frontend/useStreamSource.js'
import type { CFStreamPlayback } from '../../src/types.js'

import { StreamClientVideo } from '../../src/frontend/StreamClientVideo.js'
import { useStreamSource } from '../../src/frontend/useStreamSource.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base = 'https://customer-abc.cloudflarestream.com'
const playback = (id = 'uid1', extra: Partial<CFStreamPlayback> = {}): CFStreamPlayback => ({
  readyToStream: true,
  requiresSignedURLs: false,
  signed: false,
  status: 'ready',
  uid: 'uid1',
  urls: {
    dash: `${base}/${id}/manifest/video.mpd`,
    hls: `${base}/${id}/manifest/video.m3u8`,
    iframe: `${base}/${id}/iframe`,
    thumbnail: `${base}/${id}/thumbnails/thumbnail.jpg`,
    watch: `${base}/${id}/watch`,
  },
  ...extra,
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const renderHook = async (video: unknown, fetchImpl?: typeof fetch) => {
  const result: { current: UseStreamSourceResult | null } = { current: null }
  const Probe = () => {
    result.current = useStreamSource(video, { apiBase: '/cms/api/', collectionSlug: 'videos', fetch: fetchImpl })
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
  return { result, unmount: () => act(() => root.unmount()) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useStreamSource', () => {
  it('uses a populated document without any request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const { result, unmount } = await renderHook({ id: 1, playback: playback(), title: 'A' }, fetchImpl)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(result.current).toMatchObject({ error: null, loading: false, source: { hls: `${base}/uid1/manifest/video.m3u8`, title: 'A' } })
    await unmount()
  })

  it('fetches an unpopulated video by id with the visitor session', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => json({ id: 5, playback: playback(), title: 'Fetched' }))
    const { result, unmount } = await renderHook(5, fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]![0]).toBe('/cms/api/videos/5?depth=0')
    expect(fetchImpl.mock.calls[0]![1]).toMatchObject({ credentials: 'include' })
    expect(result.current?.source).toMatchObject({ id: 5, title: 'Fetched' })
    await unmount()
  })

  it('asks the playback endpoint for a token when the server could not sign', async () => {
    const signed = playback('jwt', { expiresAt: new Date(Date.now() + 3_600_000).toISOString(), requiresSignedURLs: true, signed: true })
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/playback')
        ? json(signed)
        : json({ id: 'p1', playback: playback('x', { requiresSignedURLs: true, urls: null }), title: 'Private' }),
    )
    const { result, unmount } = await renderHook({ id: 'p1', playback: playback('x', { requiresSignedURLs: true, urls: null }) }, fetchImpl)
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual(['/cms/api/videos/p1?depth=0', '/cms/api/videos/p1/playback'])
    expect(result.current?.source).toMatchObject({ hls: `${base}/jwt/manifest/video.m3u8`, signed: true, title: 'Private' })
    await unmount()
  })

  it('reports access and not-found errors', async () => {
    const denied = await renderHook(
      { id: 'p2', playback: playback('x', { requiresSignedURLs: true, urls: null }) },
      vi.fn<typeof fetch>(async (url) => (String(url).endsWith('/playback') ? json({ errors: [] }, 403) : json({ id: 'p2', playback: null }))),
    )
    expect(denied.result.current?.error?.message).toBe('You may not watch this video')
    expect(denied.result.current?.source).toBeNull()
    await denied.unmount()

    const missing = await renderHook(99, vi.fn<typeof fetch>(async () => json({}, 404)))
    expect(missing.result.current?.error?.message).toBe('Video not found')
    await missing.unmount()
  })

  it('fetches a fresh token when the server-signed one is about to expire', async () => {
    const soon = new Date(Date.now() + 30_000).toISOString() // inside the 60s refresh margin
    const fresh = playback('fresh', { expiresAt: new Date(Date.now() + 7_200_000).toISOString(), signed: true })
    const fetchImpl = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith('/playback') ? json(fresh) : json({ id: 3, playback: playback('old', { expiresAt: soon, signed: true }) }),
    )
    const { result, unmount } = await renderHook({ id: 3, playback: playback('old', { expiresAt: soon, signed: true }) }, fetchImpl)
    expect(result.current?.source?.hls).toBe(`${base}/fresh/manifest/video.m3u8`)
    await unmount()
  })
})

describe('StreamClientVideo', () => {
  it('renders the chosen player once the source loads', async () => {
    const container = document.createElement('div')
    const root = createRoot(container)
    const fetchImpl = vi.fn<typeof fetch>(async () => json({ id: 8, playback: playback(), title: 'Client' }))
    await act(async () =>
      root.render(
        <StreamClientVideo
          apiBase="/api"
          fetch={fetchImpl}
          player={({ source }) => <video data-testid="custom" src={source.hls} />}
          video={8}
        />,
      ),
    )
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(container.querySelector('[data-testid="custom"]')?.getAttribute('src')).toBe(`${base}/uid1/manifest/video.m3u8`)
    await act(() => root.unmount())
  })
})
