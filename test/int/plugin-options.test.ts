import { buildConfig, getPayload } from 'payload'
import { describe, expect, it } from 'vitest'

import { getVideo, videoPlugin } from '../../src/index.js'
import { createTestDatabase } from '../helpers/db.js'
import { offlineProvider } from '../helpers/payload.js'

const SLUG = 'videos'

describe('plugin options', () => {
  it('throws a helpful error when the slug collides', async () => {
    await expect(
      buildConfig({
        collections: [{ slug: SLUG, fields: [] }],
        db: (await createTestDatabase('sqlite')).adapter,
        plugins: [videoPlugin({ providers: [offlineProvider()] })],
        secret: 's',
      }),
    ).rejects.toThrow(/already exists/)
  })

  it('supports a custom slug, admin group and override', async () => {
    const db = await createTestDatabase('sqlite')
    const config = await buildConfig({
      db: db.adapter,
      plugins: [
        videoPlugin({
          collection: {
            adminGroup: 'Media',
            override: (c) => ({ ...c, fields: [...c.fields, { name: 'extra', type: 'text' }] }),
            slug: 'clips',
          },
          providers: [offlineProvider()],
        }),
      ],
      secret: 's',
      telemetry: false,
    })
    const videos = config.collections.find((c) => (c.slug as string) === 'clips')!
    expect(videos.admin.group).toBe('Media')
    expect(videos.fields.some((f) => 'name' in f && f.name === 'extra')).toBe(true)
    await db.cleanup()
  })

  it('keeps the schema but disables endpoints/hooks/UI when disabled (no providers needed)', async () => {
    const db = await createTestDatabase('sqlite')
    const config = await buildConfig({
      db: db.adapter,
      plugins: [videoPlugin({ disabled: true, providers: [] })],
      secret: 's',
      telemetry: false,
    })
    const videos = config.collections.find((c) => c.slug === SLUG)!
    expect(videos.fields.some((f) => 'name' in f && f.name === 'assetId')).toBe(true)
    expect((videos.endpoints || []).some((e) => e.path === '/upload')).toBe(false)
    expect(videos.fields.some((f) => 'name' in f && f.name === 'videoField')).toBe(false)
    const payload = await getPayload({ config, key: 'disabled' } as never)
    expect(() => getVideo(payload)).toThrow(/not installed/)
    await payload.destroy()
    await db.cleanup()
  })

  it('registers a webhook route per provider and the upload endpoints', async () => {
    const db = await createTestDatabase('sqlite')
    const config = await buildConfig({
      db: db.adapter,
      plugins: [videoPlugin({ providers: [offlineProvider()] })],
      secret: 's',
      telemetry: false,
    })
    const paths = config.collections.find((c) => c.slug === SLUG)!.endpoints || []
    expect(paths.map((e) => `${String(e.method).toUpperCase()} ${e.path}`)).toEqual(
      expect.arrayContaining(['POST /upload', 'POST /import', 'POST /sync-pending', 'POST /webhook/:provider', 'GET /:id/playback']),
    )
    await db.cleanup()
  })
})
