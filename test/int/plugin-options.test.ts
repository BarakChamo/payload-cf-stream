import { buildConfig, getPayload } from 'payload'
import { describe, expect, it } from 'vitest'

import { cfStreamPlugin, getCFStream } from '../../src/index.js'
import { createTestDatabase } from '../helpers/db.js'

const SLUG = 'cf-stream-videos'

describe('plugin options', () => {
  it('throws a helpful error when the slug collides', async () => {
    await expect(
      buildConfig({
        collections: [{ slug: SLUG, fields: [] }],
        db: (await createTestDatabase('sqlite')).adapter,
        plugins: [cfStreamPlugin({ accountId: 'a', apiToken: 't' })],
        secret: 's',
      }),
    ).rejects.toThrow(/already exists/)
  })

  it('supports a custom slug, admin group and override', async () => {
    const db = await createTestDatabase('sqlite')
    const config = await buildConfig({
      db: db.adapter,
      plugins: [
        cfStreamPlugin({
          accountId: 'a',
          apiToken: 't',
          collection: {
            adminGroup: 'Media',
            override: (c) => ({ ...c, fields: [...c.fields, { name: 'extra', type: 'text' }] }),
            slug: 'videos',
          },
        }),
      ],
      secret: 's',
      telemetry: false,
    })
    const videos = config.collections.find((c) => (c.slug as string) === 'videos')!
    expect(videos.admin.group).toBe('Media')
    expect(videos.fields.some((f) => 'name' in f && f.name === 'extra')).toBe(true)
    await db.cleanup()
  })

  it('keeps the schema but disables endpoints/hooks/UI when disabled', async () => {
    const db = await createTestDatabase('sqlite')
    const config = await buildConfig({
      db: db.adapter,
      plugins: [cfStreamPlugin({ accountId: '', apiToken: '', disabled: true })],
      secret: 's',
      telemetry: false,
    })
    const videos = config.collections.find((c) => c.slug === SLUG)!
    expect(videos.fields.some((f) => 'name' in f && f.name === 'streamUID')).toBe(true)
    expect((videos.endpoints || []).some((e) => e.path === '/upload')).toBe(false)
    expect(videos.fields.some((f) => 'name' in f && f.name === 'cfStreamVideo')).toBe(false)
    const payload = await getPayload({ config, key: 'disabled' } as never)
    expect(() => getCFStream(payload)).toThrow(/not installed/)
    await payload.destroy()
    await db.cleanup()
  })
})
