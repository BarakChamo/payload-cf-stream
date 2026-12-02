import { afterEach, describe, expect, it, vi } from 'vitest'

import { createPluginApi, VideoApiError } from '../../src/components/api.js'

type Call = { body?: BodyInit | null; credentials?: RequestCredentials; headers: Record<string, string>; method: string; url: string }

const mockFetch = (status = 200, body: unknown = {}) => {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        body: init.body,
        credentials: init.credentials,
        headers: (init.headers ?? {}) as Record<string, string>,
        method: init.method ?? 'GET',
        url,
      })
      return new Response(body === undefined ? '' : JSON.stringify(body), { status })
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('createPluginApi (admin REST client)', () => {
  const api = createPluginApi('/api/', 'videos')

  it.each([
    ['captions', () => api.captions(1), 'GET', '/api/videos/1/captions'],
    ['createDownload', () => api.createDownload(1, 'audio'), 'POST', '/api/videos/1/downloads'],
    ['createUpload', () => api.createUpload({ filename: 'a.mp4', provider: 'cloudflare', size: 1 }), 'POST', '/api/videos/upload'],
    ['deleteCaption', () => api.deleteCaption(1, 'pt-BR'), 'DELETE', '/api/videos/1/captions/pt-BR'],
    ['deleteDownload', () => api.deleteDownload(1, 'default'), 'DELETE', '/api/videos/1/downloads/default'],
    ['downloads', () => api.downloads(1), 'GET', '/api/videos/1/downloads'],
    ['generateCaption', () => api.generateCaption(1, 'en'), 'POST', '/api/videos/1/captions/en/generate'],
    ['importFromUrl', () => api.importFromUrl('https://x/y.mp4', 'T'), 'POST', '/api/videos/import'],
    ['playback', () => api.playback(1), 'GET', '/api/videos/1/playback'],
    ['sync', () => api.sync(1), 'POST', '/api/videos/1/sync'],
  ] as const)('%s → %s %s', async (_name, run, method, url) => {
    const calls = mockFetch()
    await run()
    expect(calls[0]).toMatchObject({ credentials: 'include', method, url })
  })

  it('sends JSON bodies with a content type', async () => {
    const calls = mockFetch()
    await api.importFromUrl('https://x/y.mp4', 'T')
    expect(calls[0]!.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ title: 'T', url: 'https://x/y.mp4' })
    await api.importFromUrl('https://x/y.mp4', undefined, 'mux')
    expect(JSON.parse(calls[1]!.body as string)).toEqual({ provider: 'mux', url: 'https://x/y.mp4' })
  })

  it('uploads captions as multipart without forcing a content type', async () => {
    const calls = mockFetch()
    await api.uploadCaption(1, 'en', new File(['WEBVTT'], 'en.vtt', { type: 'text/vtt' }))
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/videos/1/captions/en' })
    expect(calls[0]!.body).toBeInstanceOf(FormData)
    expect(calls[0]!.headers['Content-Type']).toBeUndefined()
  })

  it('throws VideoApiError with the server message or a fallback', async () => {
    mockFetch(403, { errors: [{ message: 'Nope' }] })
    await expect(api.sync(1)).rejects.toMatchObject({ message: 'Nope', status: 403 })
    mockFetch(500, undefined)
    const err = await api.sync(1).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(VideoApiError)
    expect(err).toMatchObject({ message: 'Request failed (HTTP 500)', status: 500 })
  })

  it('handles empty successful responses', async () => {
    mockFetch(200, undefined)
    await expect(api.deleteCaption(1, 'en')).resolves.toEqual({})
  })
})
