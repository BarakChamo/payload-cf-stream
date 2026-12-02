import { describe, expect, it } from 'vitest'

import { cfStreamLegacyCollection, cfStreamLegacyFields, mapCfStreamDoc, mapCfStreamFields } from '../../src/migrate/cfStream.js'

describe('mapCfStreamDoc', () => {
  it('maps every renamed field (§6 of the plan)', () => {
    expect(
      mapCfStreamFields({
        cloudflare: { uid: 'u1' },
        duration: 8,
        encodingProgress: 40,
        id: 1,
        replacedStreamUID: 'old',
        requireSignedURLs: true,
        status: 'inprogress',
        streamUID: 'u1',
        thumbnailTimestampPct: 0.5,
      }),
    ).toEqual({
      assetId: 'u1',
      progress: 40,
      provider: 'cloudflare',
      providerData: { uid: 'u1' },
      replacedAssetId: 'old',
      signedPlayback: true,
      status: 'processing',
      thumbnailTime: 4,
    })
  })

  it('maps every legacy status, keeps neutral ones and falls back to the stored payload', () => {
    const status = (doc: object) => mapCfStreamFields({ id: 1, streamUID: 'u', ...doc }).status
    expect(['pendingupload', 'downloading', 'queued', 'inprogress', 'live-inprogress', 'ready', 'error'].map((s) => status({ status: s }))).toEqual([
      'waiting',
      'queued',
      'queued',
      'processing',
      'processing',
      'ready',
      'error',
    ])
    expect(status({ status: 'ready' })).toBe('ready')
    expect(status({ status: 'waiting' })).toBe('waiting')
    expect(status({ cloudflare: { status: { state: 'pendingupload' } } })).toBe('waiting')
    expect(status({})).toBeNull()
  })

  it('needs both the fraction and the duration for the poster time', () => {
    expect(mapCfStreamFields({ id: 1, thumbnailTimestampPct: 0.5 }).thumbnailTime).toBeNull()
    expect(mapCfStreamFields({ duration: 10, id: 1 }).thumbnailTime).toBeNull()
  })

  it('copies the unchanged fields and neutralises nested states', () => {
    expect(
      mapCfStreamDoc({
        captions: [{ id: 'row', language: 'en', status: 'inprogress' }],
        downloads: { audio: 'inprogress', mp4: 'ready' },
        id: 1,
        title: 'T',
      }),
    ).toMatchObject({
      allowedOrigins: [],
      captions: [{ generated: false, label: null, language: 'en', status: 'processing' }],
      downloads: { audio: 'processing', mp4: 'ready' },
      readyToStream: false,
      title: 'T',
    })
  })

  it('describes the legacy schema for reading old data', () => {
    const names = (fields: { name?: string }[]) => fields.map((f) => f.name)
    expect(names(cfStreamLegacyFields() as { name?: string }[])).toEqual([
      'streamUID',
      'encodingProgress',
      'requireSignedURLs',
      'thumbnailTimestampPct',
      'replacedStreamUID',
      'cloudflare',
    ])
    const legacy = cfStreamLegacyCollection()
    expect(legacy.slug).toBe('cf-stream-videos')
    expect(names(legacy.fields as { name?: string }[])).toEqual(expect.arrayContaining(['streamUID', 'status', 'captions', 'downloads', 'cloudflare']))
    expect(cfStreamLegacyCollection({ slug: 'old-videos' }).slug).toBe('old-videos')
  })
})
