import { describe, expect, it, vi } from 'vitest'

import { MUX_CHUNK_MULTIPLE, MuxClient, MuxError } from '../../../src/providers/mux/client.js'

type Call = { body?: BodyInit | null; headers: Record<string, string>; method: string; url: string }

const data = (value: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify({ data: value }), { headers: { 'content-type': 'application/json' }, status: 200, ...init })

const fail = (status: number, type: string, ...messages: string[]) =>
  new Response(JSON.stringify({ error: { messages, type } }), { status })

const setup = (...responses: (Error | Response | ((call: Call) => Response))[]) => {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const call: Call = { body: init.body, headers: (init.headers ?? {}) as Record<string, string>, method: init.method ?? 'GET', url: String(input) }
    calls.push(call)
    const next = responses.shift()
    if (!next) {
      throw new Error(`Unexpected fetch ${call.method} ${call.url}`)
    }
    if (next instanceof Error) {
      throw next
    }
    return typeof next === 'function' ? next(call) : next
  })
  const client = new MuxClient({ fetch: fetchMock as unknown as typeof fetch, retryBaseDelayMs: 1, tokenId: 'id', tokenSecret: 'secret' })
  return { calls, client, fetchMock }
}

const BASIC = `Basic ${Buffer.from('id:secret').toString('base64')}`

describe('MuxClient', () => {
  it('requires credentials', () => {
    expect(() => new MuxClient({ tokenId: '', tokenSecret: 'x' })).toThrow(/tokenId/)
    expect(() => new MuxClient({ tokenId: 'x', tokenSecret: '' })).toThrow(/tokenSecret/)
  })

  it('authenticates with HTTP Basic and unwraps { data }', async () => {
    const { calls, client } = setup(data({ id: 'up1', status: 'waiting', url: 'https://storage/up1' }, { status: 201 }))
    const upload = await client.createUpload({ cors_origin: 'https://cms.example.com', new_asset_settings: { playback_policies: ['public'] } })
    expect(upload).toEqual({ id: 'up1', status: 'waiting', url: 'https://storage/up1' })
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://api.mux.com/video/v1/uploads' })
    expect(calls[0]!.headers).toMatchObject({ Authorization: BASIC, 'Content-Type': 'application/json' })
    expect(JSON.parse(String(calls[0]!.body))).toEqual({
      cors_origin: 'https://cms.example.com',
      new_asset_settings: { playback_policies: ['public'] },
    })
  })

  it('supports a custom base URL', async () => {
    const fetchMock = vi.fn(async () => data({ id: 'a', status: 'ready' }))
    const client = new MuxClient({ apiBaseUrl: 'http://127.0.0.1:9/', fetch: fetchMock as unknown as typeof fetch, tokenId: 'i', tokenSecret: 's' })
    await client.getAsset('a b')
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('http://127.0.0.1:9/video/v1/assets/a%20b')
  })

  it('maps every endpoint the provider uses', async () => {
    const { calls, client } = setup(
      data({ id: 'up' }),
      data({ id: 'up', status: 'cancelled' }),
      data({ id: 'a' }, { status: 201 }),
      data({ id: 'a' }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 204 }),
      data({ id: 'p', policy: 'signed' }, { status: 201 }),
      new Response(null, { status: 204 }),
      data({ id: 't', type: 'text' }, { status: 201 }),
      new Response(null, { status: 204 }),
      data([{ id: 'g', type: 'text' }], { status: 201 }),
      data({ id: 'r', resolution: 'highest' }, { status: 201 }),
      new Response(null, { status: 204 }),
      data({ id: 'k', private_key: 'cGVt' }, { status: 201 }),
      new Response(null, { status: 204 }),
    )
    await client.getUpload('up')
    await client.cancelUpload('up')
    await client.createAsset({ inputs: [{ url: 'https://x/y.mp4' }], playback_policies: ['public'] })
    await client.updateAsset('a', { meta: { title: 'T' }, thumbnail_time: 2 })
    await client.deleteThumbnailTime('a')
    expect(await client.deleteAsset('a')).toBe(true)
    await client.createPlaybackId('a', 'signed')
    await client.deletePlaybackId('a', 'p')
    await client.createTrack('a', { language_code: 'en', text_type: 'subtitles', type: 'text', url: 'https://cms/en.vtt' })
    await client.deleteTrack('a', 't')
    expect(await client.generateSubtitles('a', 'audio1', [{ language_code: 'en', name: 'English' }])).toHaveLength(1)
    await client.createStaticRendition('a', 'highest')
    await client.deleteStaticRendition('a', 'r')
    expect((await client.createSigningKey()).private_key).toBe('cGVt')
    await client.deleteSigningKey('k')
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.mux.com', '')}`)).toEqual([
      'GET /video/v1/uploads/up',
      'PUT /video/v1/uploads/up/cancel',
      'POST /video/v1/assets',
      'PATCH /video/v1/assets/a',
      'DELETE /video/v1/assets/a/thumbnail-time',
      'DELETE /video/v1/assets/a',
      'POST /video/v1/assets/a/playback-ids',
      'DELETE /video/v1/assets/a/playback-ids/p',
      'POST /video/v1/assets/a/tracks',
      'DELETE /video/v1/assets/a/tracks/t',
      'POST /video/v1/assets/a/tracks/audio1/generate-subtitles',
      'POST /video/v1/assets/a/static-renditions',
      'DELETE /video/v1/assets/a/static-renditions/r',
      'POST /system/v1/signing-keys',
      'DELETE /system/v1/signing-keys/k',
    ])
    expect(JSON.parse(String(calls[10]!.body))).toEqual({ generated_subtitles: [{ language_code: 'en', name: 'English' }] })
    expect(JSON.parse(String(calls[6]!.body))).toEqual({ policy: 'signed' })
  })

  it('lists assets with the cursor and keeps next_cursor', async () => {
    const { calls, client } = setup(new Response(JSON.stringify({ data: [{ id: 'a' }], next_cursor: 'c2' })))
    expect(await client.listAssets({ cursor: 'c1', limit: 100 })).toEqual({ data: [{ id: 'a' }], next_cursor: 'c2' })
    expect(calls[0]!.url).toBe('https://api.mux.com/video/v1/assets?cursor=c1&limit=100')
  })

  it('backs off on 429 (honouring Retry-After) and retries any method', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const { calls, client } = setup(
        fail(429, 'rate_limited', 'Too many requests'),
        new Response('', { headers: { 'retry-after': '2' }, status: 429 }),
        data({ id: 'a' }, { status: 201 }),
      )
      const pending = client.createAsset({ inputs: [{ url: 'https://x/y.mp4' }] })
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1999)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toEqual({ id: 'a' })
      expect(calls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries 5xx and network errors for idempotent requests only', async () => {
    const get = setup(new Response('oops', { status: 502 }), new TypeError('fetch failed'), data({ id: 'a', status: 'ready' }))
    expect(await get.client.getAsset('a')).toEqual({ id: 'a', status: 'ready' })
    expect(get.calls).toHaveLength(3)

    const post = setup(new TypeError('fetch failed'))
    await expect(post.client.createAsset({ inputs: [{ url: 'https://x' }] })).rejects.toMatchObject({ provider: 'mux', status: 0 })
    expect(post.calls).toHaveLength(1)

    const post500 = setup(new Response('oops', { status: 500 }))
    await expect(post500.client.createPlaybackId('a', 'public')).rejects.toMatchObject({ status: 500 })
    expect(post500.calls).toHaveLength(1)
  })

  it('gives up after maxRetries', async () => {
    const { calls, client } = setup(...Array.from({ length: 4 }, () => fail(429, 'rate_limited', 'slow down')))
    await expect(client.getAsset('a')).rejects.toThrow(/HTTP 429.*slow down/)
    expect(calls).toHaveLength(4)
  })

  it('turns error responses into MuxError', async () => {
    const { client } = setup(fail(404, 'not_found', 'Asset not found'), fail(400, 'invalid_parameters', 'bad', 'worse'), new Response('<html>', { status: 400 }))
    const notFound = await client.getAsset('x').catch((e: unknown) => e as MuxError)
    expect(notFound).toBeInstanceOf(MuxError)
    expect(notFound).toMatchObject({ isNotFound: true, isProviderError: true, provider: 'mux', status: 404, type: 'not_found' })
    const invalid = (await client.updateAsset('x', {}).catch((e: unknown) => e)) as MuxError
    expect(invalid.message).toBe('Mux API error (HTTP 400): bad; worse')
    expect(invalid.details).toEqual([{ messages: ['bad', 'worse'], type: 'invalid_parameters' }])
    const html = (await client.updateAsset('x', {}).catch((e: unknown) => e)) as MuxError
    expect(html.message).toContain('<html>')
  })

  it('resolves false when deleting a missing asset', async () => {
    const { client } = setup(fail(404, 'not_found', 'gone'))
    expect(await client.deleteAsset('a')).toBe(false)
  })

  it('PUTs a small file in one request, without credentials', async () => {
    const { calls, client } = setup(new Response(null, { status: 200 }))
    await client.putFile('https://storage/up', new Blob(['abc']), MUX_CHUNK_MULTIPLE)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'PUT', url: 'https://storage/up' })
    expect(calls[0]!.headers).toEqual({})
  })

  it('PUTs big files in Content-Range chunks, following the Range the server acknowledges', async () => {
    const size = MUX_CHUNK_MULTIPLE * 2 + 10
    const { calls, client } = setup(
      new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` }, status: 308 }),
      // The server only kept half of the second chunk: resend from there.
      new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE + 99}` }, status: 308 }),
      new Response(null, { status: 201 }),
    )
    await client.putFile('https://storage/up', new Blob([new Uint8Array(size)]), MUX_CHUNK_MULTIPLE)
    expect(calls.map((c) => c.headers['Content-Range'])).toEqual([
      `bytes 0-${MUX_CHUNK_MULTIPLE - 1}/${size}`,
      `bytes ${MUX_CHUNK_MULTIPLE}-${MUX_CHUNK_MULTIPLE * 2 - 1}/${size}`,
      `bytes ${MUX_CHUNK_MULTIPLE + 100}-${size - 1}/${size}`,
    ])
  })

  it('fails the upload on an error status', async () => {
    const { calls, client } = setup(new Response(null, { status: 400 }))
    await expect(client.putFile('https://storage/up', new Blob(['abc']))).rejects.toMatchObject({ status: 400 })
    // Client errors are not retried.
    expect(calls).toHaveLength(1)
  })

  it('retries a failed chunk (network error, 5xx, 429) with the same Content-Range, backing off exponentially', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      const size = MUX_CHUNK_MULTIPLE + 10
      const calls: Call[] = []
      const responses: (Error | Response)[] = [
        new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` }, status: 308 }),
        new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
        new Response('busy', { status: 503 }),
        new Response(null, { status: 429 }),
        new Response(null, { status: 200 }),
      ]
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        calls.push({ body: init.body, headers: (init.headers ?? {}) as Record<string, string>, method: init.method ?? 'GET', url: String(input) })
        const next = responses.shift()!
        if (next instanceof Error) {
          throw next
        }
        return next
      })
      const client = new MuxClient({ fetch: fetchMock as unknown as typeof fetch, retryBaseDelayMs: 100, tokenId: 'id', tokenSecret: 'secret' })
      const pending = client.putFile('https://storage/up', new Blob([new Uint8Array(size)]), MUX_CHUNK_MULTIPLE)
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(100)
      expect(calls).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(199)
      expect(calls).toHaveLength(3)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(4)
      await vi.advanceTimersByTimeAsync(400)
      await pending
      expect(calls).toHaveLength(5)
      const second = `bytes ${MUX_CHUNK_MULTIPLE}-${size - 1}/${size}`
      expect(calls.map((c) => c.headers['Content-Range'])).toEqual([`bytes 0-${MUX_CHUNK_MULTIPLE - 1}/${size}`, second, second, second, second])
      expect(calls.every((c) => !c.headers.Authorization)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up on a chunk after maxRetries with a MuxError naming the bytes', async () => {
    const network = setup(...Array.from({ length: 4 }, () => new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })))
    const err = (await network.client.putFile('https://storage/up', new Blob(['abc'])).catch((e: unknown) => e)) as MuxError
    expect(err).toBeInstanceOf(MuxError)
    expect(err).toMatchObject({ provider: 'mux', status: 0 })
    expect(err.message).toBe('Mux upload failed: could not send the file (3 bytes) after 4 attempts (ECONNREFUSED)')
    expect(network.calls).toHaveLength(4)

    const size = MUX_CHUNK_MULTIPLE * 2
    const server = setup(
      new Response(null, { headers: { range: `bytes=0-${MUX_CHUNK_MULTIPLE - 1}` }, status: 308 }),
      ...Array.from({ length: 4 }, () => new Response(null, { status: 502 })),
    )
    const failed = (await server.client.putFile('https://storage/up', new Blob([new Uint8Array(size)]), MUX_CHUNK_MULTIPLE).catch((e: unknown) => e)) as MuxError
    expect(failed).toBeInstanceOf(MuxError)
    expect(failed.status).toBe(502)
    expect(failed.message).toBe(`Mux upload failed (HTTP 502) sending bytes ${MUX_CHUNK_MULTIPLE}-${size - 1} of ${size} after 4 attempts`)
    expect(server.calls).toHaveLength(5)
  })
})
