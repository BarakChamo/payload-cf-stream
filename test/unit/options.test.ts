import { describe, expect, it, vi } from 'vitest'

import { cfStreamOptionsFromEnv, DEFAULT_COLLECTION_SLUG, resolveOptions } from '../../src/options.js'
import { CFStreamService, videoToDocData } from '../../src/service.js'

const base = { accountId: 'acc', apiToken: 'tok' }

describe('resolveOptions', () => {
  it('fills sensible defaults', () => {
    const o = resolveOptions(base)
    expect(o).toMatchObject({
      collectionSlug: DEFAULT_COLLECTION_SLUG,
      deleteFromCloudflare: true,
      playback: { expiresIn: 3600, populateOnRead: true },
      upload: {
        allowedOrigins: [],
        directUploadMaxBytes: 200 * 1024 * 1024,
        expiryMinutes: 360,
        maxDurationSeconds: 3600,
        requireSignedURLs: false,
        tusChunkSize: 50 * 1024 * 1024,
      },
      webhook: { toleranceSeconds: 300 },
    })
  })

  it('requires credentials unless disabled', () => {
    expect(() => resolveOptions({ ...base, accountId: '' })).toThrow(/accountId/)
    expect(() => resolveOptions({ ...base, apiToken: '' })).toThrow(/apiToken/)
    expect(() => resolveOptions({ accountId: '', apiToken: '', disabled: true })).not.toThrow()
  })

  it.each([
    [{ collection: { slug: 'bad slug!' } }, /slug/],
    [{ upload: { maxDurationSeconds: 0 } }, /maxDurationSeconds/],
    [{ upload: { maxDurationSeconds: 36001 } }, /maxDurationSeconds/],
    [{ upload: { directUploadMaxBytes: 300 * 1024 * 1024 } }, /directUploadMaxBytes/],
    [{ playback: { expiresIn: 90000 } }, /expiresIn/],
    [{ signingKey: { keyId: '' } }, /keyId/],
    [{ signingKey: { keyId: 'k' } }, /pem.*jwk/],
    [{ upload: { thumbnailTimestampPct: 2 } }, /thumbnailTimestampPct/],
    [{ upload: { scheduledDeletionDays: 0 } }, /scheduledDeletionDays/],
    [{ apiBaseUrl: 'not a url' }, /apiBaseUrl/],
    [{ deliveryBaseUrl: '/relative' }, /deliveryBaseUrl/],
    [{ playback: { accessRules: Array.from({ length: 6 }, () => ({ action: 'allow', type: 'any' })) } }, /5 rules/],
  ])('rejects invalid option %#', (extra, error) => {
    expect(() => resolveOptions({ ...base, ...(extra as object) })).toThrow(error)
  })

  it('normalises tus chunk size and delivery URL', () => {
    const o = resolveOptions({ ...base, deliveryBaseUrl: 'https://video.example.com/', upload: { tusChunkSize: 7 * 1024 * 1024 + 1 } })
    expect(o.upload.tusChunkSize % (256 * 1024)).toBe(0)
    expect(o.deliveryBaseUrl).toBe('https://video.example.com')
  })
})

describe('cfStreamOptionsFromEnv', () => {
  it('maps environment variables to options', () => {
    const o = cfStreamOptionsFromEnv(
      {},
      {
        CLOUDFLARE_ACCOUNT_ID: 'a',
        CLOUDFLARE_STREAM_ALLOWED_ORIGINS: 'example.com, *.example.com',
        CLOUDFLARE_STREAM_API_BASE_URL: 'https://proxy.example.com/client/v4',
        CLOUDFLARE_STREAM_API_TOKEN: 't',
        CLOUDFLARE_STREAM_CUSTOMER_CODE: 'abc',
        CLOUDFLARE_STREAM_DELIVERY_BASE_URL: 'https://video.example.com',
        CLOUDFLARE_STREAM_MAX_DURATION_SECONDS: '120',
        CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS: 'true',
        CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'kid',
        CLOUDFLARE_STREAM_SIGNING_KEY_PEM: 'pem',
        CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS: '600',
        CLOUDFLARE_STREAM_WATERMARK_UID: 'wm',
        CLOUDFLARE_STREAM_WEBHOOK_SECRET: 'sec',
      },
    )
    expect(o).toMatchObject({
      accountId: 'a',
      apiBaseUrl: 'https://proxy.example.com/client/v4',
      apiToken: 't',
      customerCode: 'abc',
      deliveryBaseUrl: 'https://video.example.com',
      playback: { expiresIn: 600 },
      signingKey: { keyId: 'kid', pem: 'pem' },
      upload: {
        allowedOrigins: ['example.com', '*.example.com'],
        maxDurationSeconds: 120,
        requireSignedURLs: true,
        watermarkUID: 'wm',
      },
      webhook: { secret: 'sec' },
    })
    expect(() => resolveOptions(o)).not.toThrow()
  })

  it('lets overrides win and falls back to CLOUDFLARE_API_TOKEN', () => {
    const o = cfStreamOptionsFromEnv(
      { upload: { requireSignedURLs: false } },
      { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 'generic', CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS: '1' },
    )
    expect(o.apiToken).toBe('generic')
    expect(o.upload?.requireSignedURLs).toBe(false)
    expect(o.signingKey).toBeUndefined()
    expect(o.webhook).toBeUndefined()
  })
})

describe('videoToDocData', () => {
  it('maps a Cloudflare video, ignoring -1 placeholders', () => {
    const data = videoToDocData({
      duration: -1,
      input: { height: -1, width: -1 },
      readyToStream: false,
      status: { pctComplete: '42.5', state: 'inprogress' },
      uid: 'u',
    })
    expect(data).toMatchObject({ duration: null, encodingProgress: 42.5, height: null, status: 'inprogress', width: null })
  })
})

describe('customer code discovery', () => {
  const service = (fetchImpl: typeof fetch, extra = {}) =>
    new CFStreamService(resolveOptions({ ...base, fetch: fetchImpl, ...extra }))

  const ok = (result: unknown) => new Response(JSON.stringify({ errors: [], result, success: true }))

  it('prefers deliveryBaseUrl, then customerCode', async () => {
    const f = vi.fn()
    expect(await service(f as never, { customerCode: 'cc', deliveryBaseUrl: 'https://v.example.com' }).getCustomerCode()).toBe(
      'https://v.example.com',
    )
    expect(await service(f as never, { customerCode: 'cc' }).getCustomerCode()).toBe('cc')
    expect(f).not.toHaveBeenCalled()
  })

  it('learns it from stored payloads, then the API, and caches it', async () => {
    const f = vi.fn(async () => ok([{ preview: 'https://customer-zzz9.cloudflarestream.com/u/watch', uid: 'u' }]))
    const s = service(f as never)
    expect(
      await s.getCustomerCode({ cloudflare: { playback: { hls: 'https://customer-abc1.cloudflarestream.com/x/manifest/video.m3u8' } }, id: 1 }),
    ).toBe('abc1')
    expect(f).not.toHaveBeenCalled()

    const s2 = service(f as never)
    expect(await s2.getCustomerCode()).toBe('zzz9')
    expect(await s2.getCustomerCode()).toBe('zzz9')
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('throws a helpful error when it cannot be discovered', async () => {
    const s = service((async () => ok([])) as never)
    await expect(s.getCustomerCode()).rejects.toThrow(/customerCode/)
  })
})
