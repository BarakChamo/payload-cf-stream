import { describe, expect, it, vi } from 'vitest'

import type { Config } from 'payload'

import { cfStreamOptionsFromEnv, DEFAULT_COLLECTION_SLUG, resolveOptions } from '../../src/options.js'
import { cfStreamPlugin } from '../../src/plugin.js'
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
    [{ syncPendingTask: { batchSize: 0 } }, /batchSize/],
    [{ syncPendingTask: { batchSize: 1.5 } }, /batchSize/],
    [{ syncPendingTask: { cron: 'every minute' } }, /cron/],
    [{ syncPendingTask: { cron: '* * *' } }, /cron/],
  ])('rejects invalid option %#', (extra, error) => {
    expect(() => resolveOptions({ ...base, ...(extra as object) })).toThrow(error)
  })

  it('resolves the sync-pending task option', () => {
    expect(resolveOptions(base).syncPendingTask).toBeUndefined()
    // Task only (queue/run it yourself)
    expect(resolveOptions({ ...base, syncPendingTask: true }).syncPendingTask).toEqual({
      autoRun: false,
      batchSize: 50,
      cron: undefined,
      queue: 'cf-stream',
      schedule: undefined,
      slug: 'cfStreamSyncPending',
    })
    // Cron shorthand → schedule + autoRun on the plugin's queue
    expect(resolveOptions({ ...base, syncPendingTask: { cron: ' */5 * * * * ' } }).syncPendingTask).toMatchObject({
      autoRun: true,
      cron: '*/5 * * * *',
      queue: 'cf-stream',
      schedule: [{ cron: '*/5 * * * *', queue: 'cf-stream' }],
    })
    expect(
      resolveOptions({ ...base, syncPendingTask: { autoRun: false, cron: '0 * * * * *', queue: 'video' } }).syncPendingTask,
    ).toMatchObject({ autoRun: false, schedule: [{ cron: '0 * * * * *', queue: 'video' }] })
    // Full schedule wins
    const schedule = [{ cron: '*/5 * * * *', queue: 'default' }]
    expect(
      resolveOptions({ ...base, syncPendingTask: { batchSize: 5, cron: '* * * * *', schedule, slug: 'cfSync' } }).syncPendingTask,
    ).toMatchObject({ batchSize: 5, schedule, slug: 'cfSync' })
  })

  it('normalises tus chunk size and delivery URL', () => {
    const o = resolveOptions({ ...base, deliveryBaseUrl: 'https://video.example.com/', upload: { tusChunkSize: 7 * 1024 * 1024 + 1 } })
    expect(o.upload.tusChunkSize % (256 * 1024)).toBe(0)
    expect(o.deliveryBaseUrl).toBe('https://video.example.com')
  })
})

describe('cfStreamPlugin jobs wiring', () => {
  const apply = (options: Parameters<typeof cfStreamPlugin>[0], config: Partial<Config> = {}): Config =>
    cfStreamPlugin(options)({ collections: [], ...config } as Config) as Config
  const tasksOf = (c: Config) => (c.jobs?.tasks ?? []).map((t) => t.slug)

  it('adds no task by default', () => {
    expect(tasksOf(apply(base))).toEqual([])
  })

  it('registers the task, schedule and an autoRun entry from `cron`, keeping existing jobs config', () => {
    const existingTask = { handler: () => ({ output: {} }), slug: 'mine' }
    const config = apply(
      { ...base, syncPendingTask: { cron: '*/2 * * * *' } },
      { jobs: { autoRun: [{ cron: '0 * * * *', queue: 'default' }], tasks: [existingTask as never] } },
    )
    expect(tasksOf(config)).toEqual(['mine', 'cfStreamSyncPending'])
    const task = config.jobs!.tasks!.find((t) => t.slug === 'cfStreamSyncPending')!
    expect(task.schedule).toEqual([{ cron: '*/2 * * * *', queue: 'cf-stream' }])
    expect(config.jobs!.autoRun).toEqual([
      { cron: '0 * * * *', queue: 'default' },
      { cron: '*/2 * * * *', queue: 'cf-stream' },
    ])
  })

  it('extends an autoRun function and respects autoRun: false', async () => {
    const fnConfig = apply(
      { ...base, syncPendingTask: { cron: '* * * * *' } },
      { jobs: { autoRun: async () => [{ cron: '0 0 * * *', queue: 'nightly' }] } },
    )
    const autoRun = fnConfig.jobs!.autoRun as (p: unknown) => Promise<unknown[]>
    expect(await autoRun({})).toEqual([
      { cron: '0 0 * * *', queue: 'nightly' },
      { cron: '* * * * *', queue: 'cf-stream' },
    ])
    const manual = apply({ ...base, syncPendingTask: { autoRun: false, cron: '* * * * *' } })
    expect(manual.jobs!.autoRun).toBeUndefined()
    expect(tasksOf(manual)).toEqual(['cfStreamSyncPending'])
  })

  it('does not register the task when disabled', () => {
    const config = apply({ accountId: '', apiToken: '', disabled: true, syncPendingTask: { cron: '* * * * *' } })
    expect(config.jobs).toBeUndefined()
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
        CLOUDFLARE_STREAM_SYNC_CRON: '*/5 * * * *',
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
      syncPendingTask: { cron: '*/5 * * * *' },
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
