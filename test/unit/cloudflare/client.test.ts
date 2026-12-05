import { describe, expect, it, vi } from 'vitest'

import {
  BASIC_UPLOAD_MAX_BYTES,
  CloudflareStreamError,
  hasCustomMeta,
  StreamClient,
  UPLOAD_MAX_DURATION_SECONDS,
} from '../../../src/providers/cloudflare/client.js'
import { decodeTusMetadata } from '../../../src/providers/cloudflare/tus.js'

type Call = { body?: BodyInit | null; headers: Record<string, string>; method: string; url: string }

const ok = (result: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify({ errors: [], messages: [], result, success: true }), {
    headers: { 'content-type': 'application/json' },
    status: 200,
    ...init,
  })

const fail = (status: number, errors: { code: number; message: string }[]) =>
  new Response(JSON.stringify({ errors, messages: [], result: null, success: false }), { status })

const setup = (...responses: (Response | ((call: Call) => Response))[]) => {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = {
      body: init.body,
      headers: (init.headers ?? {}) as Record<string, string>,
      method: init.method ?? 'GET',
      url: String(input),
    }
    calls.push(call)
    const next = responses.shift()
    if (!next) {
      throw new Error(`Unexpected fetch ${call.method} ${call.url}`)
    }
    return typeof next === 'function' ? next(call) : next
  })
  const client = new StreamClient({
    accountId: 'acc',
    apiToken: 'tok',
    fetch: fetchMock as unknown as typeof fetch,
    retryBaseDelayMs: 1,
  })
  return { calls, client, fetchMock }
}

const BASE = 'https://api.cloudflare.com/client/v4/accounts/acc/stream'

describe('StreamClient', () => {
  it('requires credentials', () => {
    expect(() => new StreamClient({ accountId: '', apiToken: 'x' })).toThrow(/accountId/)
    expect(() => new StreamClient({ accountId: 'x', apiToken: '' })).toThrow(/apiToken/)
  })

  it('supports a custom base URL', () => {
    const client = new StreamClient({ accountId: 'a b', apiBaseUrl: 'http://localhost:9999/v4/', apiToken: 't' })
    expect(client.streamUrl).toBe('http://localhost:9999/v4/accounts/a%20b/stream')
  })

  it('creates direct uploads with auth + JSON body', async () => {
    const { calls, client } = setup(ok({ uid: 'u1', uploadURL: 'https://upload.videodelivery.net/u1' }))
    const result = await client.createDirectUpload({ maxDurationSeconds: 60, meta: { name: 'x' } })
    expect(result.uid).toBe('u1')
    expect(calls[0]).toMatchObject({ method: 'POST', url: `${BASE}/direct_upload` })
    expect(calls[0]!.headers.Authorization).toBe('Bearer tok')
    expect(calls[0]!.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ maxDurationSeconds: 60, meta: { name: 'x' } })
  })

  it('creates tus uploads with metadata and reads Location / stream-media-id', async () => {
    const { calls, client } = setup(
      new Response(null, {
        headers: { location: 'https://upload.videodelivery.net/tus/u2?tusv2=true', 'stream-media-id': 'u2' },
        status: 201,
      }),
    )
    const result = await client.createTusUpload({
      allowedOrigins: ['example.com', 'a.example.com'],
      creator: 'user-1',
      maxDurationSeconds: 600,
      name: 'clip.mp4',
      requireSignedURLs: true,
      uploadLength: 12345,
    })
    expect(result).toEqual({ location: 'https://upload.videodelivery.net/tus/u2?tusv2=true', uid: 'u2' })
    expect(calls[0]!.url).toBe(`${BASE}?direct_user=true`)
    expect(calls[0]!.headers).toMatchObject({
      'Tus-Resumable': '1.0.0',
      'Upload-Creator': 'user-1',
      'Upload-Length': '12345',
    })
    expect(decodeTusMetadata(calls[0]!.headers['Upload-Metadata'])).toEqual({
      allowedorigins: 'example.com,a.example.com',
      maxdurationseconds: '600',
      name: 'clip.mp4',
      requiresignedurls: true,
    })
  })

  it('errors when tus headers are missing or the length is invalid', async () => {
    const { client } = setup(new Response(null, { status: 201 }))
    await expect(client.createTusUpload({ uploadLength: 10 })).rejects.toThrow(/Location/)
    await expect(client.createTusUpload({ uploadLength: 0 })).rejects.toThrow(/uploadLength/)
  })

  it('unwraps API errors into CloudflareStreamError', async () => {
    const { client } = setup(fail(403, [{ code: 10002, message: 'Authorization Failure' }]))
    const err = await client.getVideo('x').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CloudflareStreamError)
    expect(err).toMatchObject({ errors: [{ code: 10002 }], status: 403 })
    expect((err as Error).message).toMatch(/10002: Authorization Failure/)
  })

  it('treats success:false with HTTP 200 as an error', async () => {
    const { client } = setup(fail(200, [{ code: 10011, message: 'Storage capacity exceeded' }]))
    await expect(client.createDirectUpload({ maxDurationSeconds: 1 })).rejects.toThrow(/10011/)
  })

  it('handles non-JSON error bodies', async () => {
    const { client } = setup(new Response('Bad gateway html', { status: 400 }))
    await expect(client.getVideo('x')).rejects.toThrow(/HTTP 400.*Bad gateway/)
  })

  it('retries 429 (honouring retry-after) and 5xx', async () => {
    vi.useFakeTimers()
    try {
      const { client, fetchMock } = setup(
        new Response('', { headers: { 'retry-after': '1' }, status: 429 }),
        new Response('', { status: 502 }),
        ok({ uid: 'v' }),
      )
      const promise = client.getVideo('v')
      await vi.runAllTimersAsync()
      await expect(promise).resolves.toEqual({ uid: 'v' })
      expect(fetchMock).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up after maxRetries', async () => {
    const { client } = setup(...Array.from({ length: 4 }, () => new Response('', { status: 503 })))
    await expect(client.getVideo('v')).rejects.toMatchObject({ status: 503 })
  })

  it('deleteVideo returns false for missing videos and rethrows other errors', async () => {
    const { client } = setup(
      new Response(null, { status: 200 }),
      fail(404, [{ code: 10003, message: 'Not Found' }]),
      fail(403, [{ code: 10002, message: 'nope' }]),
    )
    await expect(client.deleteVideo('a')).resolves.toBe(true)
    await expect(client.deleteVideo('b')).resolves.toBe(false)
    await expect(client.deleteVideo('c')).rejects.toBeInstanceOf(CloudflareStreamError)
  })

  it('lists videos with query params, updates and gets', async () => {
    const { calls, client } = setup(ok([{ uid: 'a' }]), ok({ uid: 'a' }), ok({ uid: 'a' }))
    await client.listVideos({ creator: 'me', limit: 10, status: 'ready' })
    await client.updateVideo('a', { requireSignedURLs: true })
    await client.getVideo('a')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${BASE}?creator=me&limit=10&status=ready`,
      `POST ${BASE}/a`,
      `GET ${BASE}/a`,
    ])
  })

  it('copies from URL', async () => {
    const { calls, client } = setup(ok({ status: { state: 'downloading' }, uid: 'c' }), ok({ status: { state: 'downloading' }, uid: 'd' }))
    await client.uploadFromUrl({ input: 'https://x/y.mp4', meta: { name: 'n' } })
    expect(calls[0]!.url).toBe(`${BASE}/copy`)
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ input: 'https://x/y.mp4', meta: { name: 'n' } })
    // The deprecated `url` is sent as `input`.
    await client.uploadFromUrl({ url: 'https://x/z.mp4' })
    expect(JSON.parse(calls[1]!.body as string)).toEqual({ input: 'https://x/z.mp4' })
  })

  it('uploads small files through a direct upload created with every setting, with no update afterwards', async () => {
    const uploadURL = 'https://upload.videodelivery.net/f'
    const { calls, client } = setup(
      ok({ uid: 'f', uploadURL }),
      new Response(null, { status: 200 }),
      ok({ meta: { name: 'a.mp4' }, requireSignedURLs: true, uid: 'f' }),
    )
    const video = await client.uploadFile(new Uint8Array([1, 2, 3]), {
      allowedOrigins: ['example.com'],
      creator: 'c',
      expiry: '2030-01-01T00:00:00Z',
      filename: 'a.mp4',
      maxDurationSeconds: 120,
      meta: { team: 'x' },
      requireSignedURLs: true,
      scheduledDeletion: '2030-02-01T00:00:00Z',
      thumbnailTimestampPct: 0.5,
      watermark: { uid: 'wm' },
    })
    expect(video).toMatchObject({ requireSignedURLs: true, uid: 'f' })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${BASE}/direct_upload`, `POST ${uploadURL}`, `GET ${BASE}/f`])
    expect(JSON.parse(calls[0]!.body as string)).toEqual({
      allowedOrigins: ['example.com'],
      creator: 'c',
      expiry: '2030-01-01T00:00:00Z',
      maxDurationSeconds: 120,
      meta: { name: 'a.mp4', team: 'x' },
      requireSignedURLs: true,
      scheduledDeletion: '2030-02-01T00:00:00Z',
      thumbnailTimestampPct: 0.5,
      watermark: { uid: 'wm' },
    })
    // The file goes to the one-time URL as multipart `file`, without the API token.
    const form = calls[1]!.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect((form.get('file') as File).name).toBe('a.mp4')
    expect((form.get('file') as File).size).toBe(3)
    expect(calls[1]!.headers).toEqual({})
  })

  it('reserves the maximum duration and names the video when no settings are given', async () => {
    const { calls, client } = setup(ok({ uid: 'f', uploadURL: 'https://upload/f' }), new Response(null), ok({ uid: 'f' }))
    await client.uploadFile(new Blob([new Uint8Array([1])]))
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ maxDurationSeconds: UPLOAD_MAX_DURATION_SECONDS, meta: { name: 'upload' } })
    const named = setup(ok({ uid: 'g', uploadURL: 'https://upload/g' }), new Response(null), ok({ uid: 'g' }))
    await named.client.uploadFile(new Uint8Array([1]), { filename: 'file.mp4', meta: { name: 'Title' } })
    expect(JSON.parse(named.calls[0]!.body as string)).toMatchObject({ meta: { name: 'Title' } })
    // Cloudflare renames the video after the uploaded file, so the part carries the video's name.
    expect((((named.calls[1]!.body as FormData).get('file')) as File).name).toBe('Title')
  })

  it('deletes the pending video when the file upload is rejected or fails', async () => {
    const rejected = setup(
      ok({ uid: 'f', uploadURL: 'https://upload/f' }),
      fail(413, [{ code: 10005, message: 'Duration exceeds maxDurationSeconds' }]),
      ok(null),
    )
    await expect(rejected.client.uploadFile(new Uint8Array([1]))).rejects.toMatchObject({
      message: expect.stringContaining('maxDurationSeconds'),
      status: 413,
    })
    expect(rejected.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${BASE}/direct_upload`,
      'POST https://upload/f',
      `DELETE ${BASE}/f`,
    ])

    const networkError = () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    }
    const broken = setup(ok({ uid: 'f', uploadURL: 'https://upload/f' }), networkError, ok(null))
    const err = await broken.client.uploadFile(new Uint8Array([1])).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CloudflareStreamError)
    expect(err).toMatchObject({ message: expect.stringContaining('ECONNRESET'), status: 0 })
    // Not retried; the pending video is removed.
    expect(broken.calls.map((c) => c.method)).toEqual(['POST', 'POST', 'DELETE'])
  })

  it('retries 5xx for idempotent requests only (a POST may already have created the video)', async () => {
    const fail = () => new Response('oops', { status: 502 })
    const get = setup(fail, ok({ uid: 'v' }))
    expect(await get.client.getVideo('v')).toMatchObject({ uid: 'v' })
    expect(get.fetchMock).toHaveBeenCalledTimes(2)
    const post = setup(fail, ok({ uid: 'v' }))
    await expect(post.client.uploadFromUrl({ input: 'https://x/a.mp4' })).rejects.toThrow()
    expect(post.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries network failures for idempotent requests and reports them clearly', async () => {
    const networkError = () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    }
    const { client, fetchMock } = setup(networkError, ok({ uid: 'v' }))
    expect(await client.getVideo('v')).toMatchObject({ uid: 'v' })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // POST is never retried (it could create a duplicate), and the error names the cause.
    const post = setup(networkError)
    const err = await post.client.uploadFromUrl({ url: 'https://example.com/a.mp4' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CloudflareStreamError)
    expect(err).toMatchObject({ message: expect.stringContaining('ECONNRESET'), status: 0 })
    expect(post.fetchMock).toHaveBeenCalledTimes(1)
  })

  it('surfaces tus chunk failures as CloudflareStreamError', async () => {
    const { client } = setup(fail(413, [{ code: 10011, message: 'Chunk too large' }]))
    await expect(client.tusPatchAll('https://tus/u', new Blob([new Uint8Array(10)]))).rejects.toMatchObject({
      message: expect.stringContaining('Chunk too large'),
      status: 413,
    })
  })

  it('uploads large files via tus with Cloudflare-compatible chunks', async () => {
    const size = BASIC_UPLOAD_MAX_BYTES + 1
    const blob = { size, slice: (a: number, b: number) => new Blob([new Uint8Array(b - a)]) } as unknown as Blob
    Object.setPrototypeOf(blob, Blob.prototype)
    const patchSizes: number[] = []
    let offset = 0
    const patch = (call: Call) => {
      const chunk = call.body as Blob
      expect(call.headers['Upload-Offset']).toBe(String(offset))
      patchSizes.push(chunk.size)
      offset += chunk.size
      return new Response(null, { headers: { 'upload-offset': String(offset) }, status: 204 })
    }
    const chunk = 100 * 1024 * 1024
    const n = Math.ceil(size / chunk)
    const { calls, client } = setup(
      new Response(null, { headers: { location: 'https://tus/u', 'stream-media-id': 'big' }, status: 201 }),
      ...Array.from({ length: n }, () => patch),
      ok({ uid: 'big' }),
    )
    const video = await client.uploadFile(blob, { chunkSize: chunk, filename: 'big.mp4' })
    expect(video.uid).toBe('big')
    expect(patchSizes).toEqual([chunk, chunk, size - 2 * chunk])
    expect(calls.at(-1)!.url).toBe(`${BASE}/big`)
    // Only a name: no update call.
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })

  it('sends large-file settings in tus metadata and sets custom meta before sending bytes', async () => {
    const size = BASIC_UPLOAD_MAX_BYTES + 1
    const blob = { size, slice: (a: number, b: number) => new Blob([new Uint8Array(b - a)]) } as unknown as Blob
    Object.setPrototypeOf(blob, Blob.prototype)
    const { calls, client } = setup(
      new Response(null, { headers: { location: 'https://tus/u', 'stream-media-id': 'big' }, status: 201 }),
      ok({ meta: { name: 'Big', team: 'x' }, uid: 'big' }),
      new Response(null, { headers: { 'upload-offset': String(size) }, status: 204 }),
      ok({ uid: 'big' }),
    )
    await client.uploadFile(blob, {
      chunkSize: 200 * 1024 * 1024,
      creator: 'c',
      expiry: '2030-01-01T00:00:00Z',
      filename: 'big.mp4',
      maxDurationSeconds: 60,
      meta: { name: 'Big', team: 'x' },
      requireSignedURLs: true,
      watermark: { uid: 'wm' },
    })
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${BASE}?direct_user=true`,
      `POST ${BASE}/big`,
      'PATCH https://tus/u',
      `GET ${BASE}/big`,
    ])
    expect(calls[0]!.headers['Upload-Creator']).toBe('c')
    expect(decodeTusMetadata(calls[0]!.headers['Upload-Metadata'])).toEqual({
      expiry: '2030-01-01T00:00:00Z',
      maxdurationseconds: '60',
      name: 'Big',
      requiresignedurls: true,
      watermark: 'wm',
    })
    expect(JSON.parse(calls[1]!.body as string)).toEqual({ meta: { name: 'Big', team: 'x' } })
  })

  it('tells custom meta apart from a name', () => {
    expect(hasCustomMeta(undefined)).toBe(false)
    expect(hasCustomMeta({ name: 'a' })).toBe(false)
    expect(hasCustomMeta({ name: 'a', team: 'x' })).toBe(true)
  })

  it('manages signing keys and tokens', async () => {
    const { calls, client } = setup(ok({ id: 'k', jwk: 'j', pem: 'p' }), ok([{ id: 'k' }]), ok(null), ok({ token: 't' }))
    expect(await client.createSigningKey()).toMatchObject({ id: 'k' })
    expect(await client.listSigningKeys()).toHaveLength(1)
    await client.deleteSigningKey('k')
    expect(await client.createToken('v', { exp: 1 })).toBe('t')
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${BASE}/keys`,
      `GET ${BASE}/keys`,
      `DELETE ${BASE}/keys/k`,
      `POST ${BASE}/v/token`,
    ])
  })

  it('manages captions', async () => {
    const { calls, client } = setup(
      ok([]),
      ok({ language: 'en' }),
      ok({ generated: true, language: 'fr' }),
      new Response('WEBVTT\n', { status: 200 }),
      ok(''),
    )
    await client.listCaptions('v')
    await client.uploadCaption('v', 'en', 'WEBVTT\n')
    await client.generateCaption('v', 'fr')
    expect(await client.getCaptionVtt('v', 'en')).toBe('WEBVTT\n')
    await client.deleteCaption('v', 'en')
    expect(calls[1]!.method).toBe('PUT')
    expect(calls[1]!.body).toBeInstanceOf(FormData)
    expect(calls.map((c) => c.url.replace(BASE, ''))).toEqual([
      '/v/captions',
      '/v/captions/en',
      '/v/captions/fr/generate',
      '/v/captions/en/vtt',
      '/v/captions/en',
    ])
  })

  it('manages audio tracks', async () => {
    const track = { default: false, label: 'Dub', status: 'queued', uid: 'a1' }
    const { calls, client } = setup(ok({ audio: [track] }), ok(track), ok({ ...track, default: true }), ok('ok'), ok({}))
    expect(await client.listAudioTracks('v')).toEqual([track])
    await client.copyAudioTrack('v', { label: 'Dub', url: 'https://x/a.m4a' })
    await client.updateAudioTrack('v', 'a1', { default: true })
    await client.deleteAudioTrack('v', 'a1')
    // A video without tracks may answer without the `audio` key.
    expect(await client.listAudioTracks('v')).toEqual([])
    expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toEqual([
      'GET /v/audio',
      'POST /v/audio/copy',
      'PATCH /v/audio/a1',
      'DELETE /v/audio/a1',
      'GET /v/audio',
    ])
    expect(JSON.parse(calls[1]!.body as string)).toEqual({ label: 'Dub', url: 'https://x/a.m4a' })
    expect(JSON.parse(calls[2]!.body as string)).toEqual({ default: true })
  })

  it('manages downloads', async () => {
    const { calls, client } = setup(ok({ default: { status: 'inprogress' } }), ok({}), ok({}), ok(null))
    await client.createDownload('v')
    await client.createDownload('v', 'audio')
    await client.getDownloads('v')
    await client.deleteDownload('v', 'audio')
    expect(calls.map((c) => `${c.method} ${c.url.replace(BASE, '')}`)).toEqual([
      'POST /v/downloads',
      'POST /v/downloads/audio',
      'GET /v/downloads',
      'DELETE /v/downloads/audio',
    ])
  })

  it('manages webhooks (null when none configured)', async () => {
    const { client } = setup(
      ok({ notificationUrl: 'https://x', secret: 's' }),
      fail(404, [{ code: 10003, message: 'Not Found' }]),
      ok(null),
      ok({ totalStorageMinutes: 0, totalStorageMinutesLimit: 1000, videoCount: 0 }),
    )
    expect(await client.setWebhook('https://x')).toMatchObject({ secret: 's' })
    expect(await client.getWebhook()).toBeNull()
    await client.deleteWebhook()
    expect(await client.storageUsage()).toMatchObject({ totalStorageMinutesLimit: 1000 })
  })
})

describe('error details', () => {
  it('includes Cloudflare `messages` details in error text', async () => {
    const res = new Response(
      JSON.stringify({
        errors: [{ code: 10005, message: 'Bad Request' }],
        messages: [{ code: 10005, message: 'could not determine the size of the file' }],
        result: null,
        success: false,
      }),
      { status: 400 },
    )
    const client = new StreamClient({ accountId: 'a', apiToken: 't', fetch: (async () => res) as never })
    await expect(client.uploadFromUrl({ url: 'https://x' })).rejects.toThrow(/Bad Request; could not determine the size/)
  })
})
