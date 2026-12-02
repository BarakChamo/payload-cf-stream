import { describe, expect, it } from 'vitest'

import { videoOptionsFromEnv } from '../../src/env.js'
import { resolveOptions } from '../../src/options.js'
import { CloudflareStreamProvider } from '../../src/providers/cloudflare/provider.js'
import { StubProvider } from '../helpers/stubProvider.js'

const cloudflareEnv = { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_STREAM_API_TOKEN: 't' }

describe('videoOptionsFromEnv', () => {
  it('configures Cloudflare Stream from CLOUDFLARE_* variables', () => {
    const o = videoOptionsFromEnv({}, { ...cloudflareEnv, CLOUDFLARE_STREAM_WEBHOOK_SECRET: 'sec' })
    expect(o.providers).toHaveLength(1)
    const [provider] = o.providers as [CloudflareStreamProvider]
    expect(provider).toBeInstanceOf(CloudflareStreamProvider)
    expect(provider.options).toMatchObject({ accountId: 'a', apiToken: 't', webhook: { secret: 'sec' } })
    expect(() => resolveOptions(o)).not.toThrow()
  })

  it('configures no provider without credentials', () => {
    const o = videoOptionsFromEnv({}, {})
    expect(o.providers).toEqual([])
    expect(() => resolveOptions(o)).toThrow(/`providers` is required/)
  })

  it('maps the core variables, with the old CLOUDFLARE_STREAM_* names as fallbacks', () => {
    expect(
      videoOptionsFromEnv({}, { ...cloudflareEnv, VIDEO_SIGNED_PLAYBACK: 'true', VIDEO_SYNC_CRON: '*/5 * * * *', VIDEO_TOKEN_TTL_SECONDS: '600' }),
    ).toMatchObject({ playback: { expiresIn: 600 }, syncPendingTask: { cron: '*/5 * * * *' }, upload: { signedPlayback: true } })
    expect(
      videoOptionsFromEnv(
        {},
        {
          ...cloudflareEnv,
          CLOUDFLARE_STREAM_REQUIRE_SIGNED_URLS: '1',
          CLOUDFLARE_STREAM_SYNC_CRON: '* * * * *',
          CLOUDFLARE_STREAM_TOKEN_TTL_SECONDS: '120',
        },
      ),
    ).toMatchObject({ playback: { expiresIn: 120 }, syncPendingTask: { cron: '* * * * *' }, upload: { signedPlayback: true } })
    expect(videoOptionsFromEnv({}, { ...cloudflareEnv, VIDEO_DEFAULT_PROVIDER: 'cloudflare' }).defaultProvider).toBe('cloudflare')
  })

  it('lets overrides win, per provider and for the plugin', () => {
    const o = videoOptionsFromEnv(
      {
        cloudflare: { upload: { directUploadMaxBytes: 1024 } },
        collection: { slug: 'clips' },
        upload: { signedPlayback: false },
      },
      { ...cloudflareEnv, CLOUDFLARE_STREAM_MAX_DURATION_SECONDS: '120', VIDEO_SIGNED_PLAYBACK: 'yes' },
    )
    expect(o.upload?.signedPlayback).toBe(false)
    expect(o.collection?.slug).toBe('clips')
    expect((o.providers[0] as CloudflareStreamProvider).options.upload).toMatchObject({ directUploadMaxBytes: 1024, maxDurationSeconds: 120 })

    const stub = new StubProvider()
    expect(videoOptionsFromEnv({ providers: [stub] }, cloudflareEnv).providers).toEqual([stub])
  })

  it('reports a missing Cloudflare token clearly', () => {
    expect(() => videoOptionsFromEnv({}, { CLOUDFLARE_ACCOUNT_ID: 'a' })).toThrow(/`apiToken` is required/)
  })
})
