/**
 * The provider against the in-process fake, without Payload: tus signing, playback signing, captions.
 */
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { bunnyStream, type BunnyStreamProvider } from '../../../src/providers/bunny/provider.js'
import { FakeBunnyStream } from '../../../src/testing/bunny.js'

let fake: FakeBunnyStream
let provider: BunnyStreamProvider

beforeAll(async () => {
  fake = await new FakeBunnyStream({ processingDelayMs: 20 }).start()
})
afterAll(async () => {
  await fake?.stop()
})
beforeEach(() => {
  fake.reset()
  provider = bunnyStream(fake.providerOptions)
})

const upload = (endpoint: string, headers: Record<string, string>, metadata: Record<string, string>, data = Buffer.from('fake video bytes')) =>
  new Promise<void>((resolve, reject) => {
    new tus.Upload(data, { endpoint, headers, metadata: { filetype: 'video/mp4', ...metadata }, onError: reject, onSuccess: () => resolve(), retryDelays: [] }).start()
  })

describe('tus uploads', () => {
  it('creates the video and signs headers the tus endpoint accepts', async () => {
    const direct = await provider.createDirectUpload({ creator: 'u1', meta: { campaign: 'x' }, signedPlayback: false, size: 16, thumbnailTime: 1.5, title: 'Clip' })
    expect(direct).toMatchObject({ endpoint: `${fake.url}/tusupload`, metadata: { thumbnailTime: '1500', title: 'Clip' }, protocol: 'tus' })
    if (direct.protocol !== 'tus') {
      throw new Error('expected tus')
    }
    const guid = direct.ref.assetId!
    expect(direct.headers).toMatchObject({ LibraryId: fake.libraryId, VideoId: guid })
    expect(Number(direct.headers!.AuthorizationExpire)).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 3600)
    expect(JSON.stringify(direct)).not.toContain(fake.apiKey)
    expect(fake.videos.get(guid)!.metaTags).toEqual([
      { property: 'campaign', value: 'x' },
      { property: 'creator', value: 'u1' },
    ])

    await upload(direct.endpoint!, direct.headers!, direct.metadata!)
    expect((await provider.getAsset({ assetId: guid }))!.status).not.toBe('waiting')
  })

  it('rejects tampered, expired and incomplete signatures', async () => {
    const direct = await provider.createDirectUpload({ signedPlayback: false, size: 16, title: 'Clip' })
    if (direct.protocol !== 'tus') {
      throw new Error('expected tus')
    }
    const headers = direct.headers!
    await expect(upload(direct.endpoint!, { ...headers, AuthorizationSignature: '0'.repeat(64) }, direct.metadata!)).rejects.toThrow(/401/)
    await expect(upload(direct.endpoint!, { ...headers, AuthorizationExpire: '1000' }, direct.metadata!)).rejects.toThrow(/400/)
    await expect(upload(direct.endpoint!, { ...headers, VideoId: 'other' }, direct.metadata!)).rejects.toThrow(/401/)
    const { AuthorizationSignature: _s, ...unsigned } = headers
    await expect(upload(direct.endpoint!, unsigned, direct.metadata!)).rejects.toThrow(/401/)
    // A signature made with a different API key.
    const other = bunnyStream({ ...fake.providerOptions, apiKey: 'wrong-key' })
    await expect(other.createDirectUpload({ signedPlayback: false, size: 1, title: 'x' })).rejects.toThrow(/401/)
  })
})

describe('playback', () => {
  it('builds unsigned URLs when the library has no token authentication', async () => {
    const { assetId } = fake.addAsset()
    const asset = (await provider.getAsset({ assetId }))!
    const result = await provider.playback({ assetId, providerData: asset.providerData, signedPlayback: false }, { allowNetwork: false, expiresIn: 60, sign: true })
    expect(result).toMatchObject({ signed: false })
    expect(result.urls).toEqual({
      animated: `${fake.cdnBaseUrl}/${assetId}/preview.webp`,
      hls: `${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`,
      iframe: `${fake.url}/embed/${fake.libraryId}/${assetId}?autoplay=false`,
      poster: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
      thumbnail: `${fake.cdnBaseUrl}/${assetId}/thumbnail.jpg`,
    })
    for (const url of Object.values(result.urls!)) {
      expect((await fetch(url)).status).toBe(200)
    }
  })

  it('signs every URL with the library keys, and withholds them from readers who may not sign', async () => {
    const signing = bunnyStream({ ...fake.providerOptions, ...fake.localSigningOptions() })
    const { assetId } = fake.addAsset()
    const stored = { assetId, signedPlayback: false }
    const result = await signing.playback(stored, { allowNetwork: false, expiresIn: 120, sign: true })
    expect(result.signed).toBe(true)
    expect(result.token).toMatch(/^HS256-/)
    expect(Date.parse(result.expiresAt!) - Date.now()).toBeLessThanOrEqual(120_000)
    expect(result.urls!.hls).toContain('/bcdn_token=HS256-')
    expect(new URL(result.urls!.iframe).searchParams.get('token')).toMatch(/^[0-9a-f]{64}$/)
    for (const url of Object.values(result.urls!)) {
      expect((await fetch(url)).status).toBe(200)
    }
    // Unsigned URLs no longer work…
    expect((await fetch(`${fake.cdnBaseUrl}/${assetId}/playlist.m3u8`)).status).toBe(403)
    expect((await fetch(`${fake.url}/embed/${fake.libraryId}/${assetId}`)).status).toBe(403)
    // …and readers without playback permission get nothing.
    expect(await signing.playback(stored, { allowNetwork: false, expiresIn: 60, sign: false })).toEqual({ signed: false, urls: null })
    // Docs mirror the library: every video is signed.
    expect((await signing.getAsset({ assetId }))!.signedPlayback).toBe(true)
  })

  it('adds the MP4 fallback when the video has one', async () => {
    fake.library.mp4Fallback = true
    const { assetId } = fake.addAsset()
    const asset = (await provider.getAsset({ assetId }))!
    const result = await provider.playback({ assetId, providerData: asset.providerData, signedPlayback: false }, { allowNetwork: false, expiresIn: 60, sign: true })
    expect(result.urls!.downloadMp4).toBe(`${fake.cdnBaseUrl}/${assetId}/play_720p.mp4`)
    expect((await fetch(result.urls!.downloadMp4!)).status).toBe(200)
  })
})

describe('captions', () => {
  it('lists a requested transcription as processing until Bunny reports the track', async () => {
    const { assetId } = fake.addAsset()
    const track = await provider.captions.generate!({ assetId }, 'de')
    expect(track).toEqual({ generated: true, label: 'de (auto-generated)', language: 'de-auto', status: 'processing' })
    expect(await provider.captions.list({ assetId })).toEqual([track])
    await expect.poll(async () => (await provider.captions.list({ assetId }))[0]?.status, { timeout: 2000 }).toBe('ready')
    await provider.captions.remove({ assetId }, 'de-auto')
    expect(await provider.captions.list({ assetId })).toEqual([])
    await expect(provider.captions.generate!({ assetId }, 'english')).rejects.toMatchObject({ status: 400 })
  })
})
