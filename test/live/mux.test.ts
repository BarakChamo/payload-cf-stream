/**
 * Live tests against a real Mux environment (MUX_TOKEN_ID + MUX_TOKEN_SECRET; a token with Mux Video
 * read/write, plus System write unless MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE are set).
 * Skipped automatically without credentials. Every asset is a Mux *test* asset (free, deleted by Mux
 * after 24 hours) tagged with meta.creator_id=payload-video-streaming-test, and everything the suite
 * creates is deleted in teardown (`npm run cleanup:live:mux` is a safety net).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { MuxVideoOptions } from '../../src/providers/mux/options.js'
import type { MuxAsset } from '../../src/providers/mux/types.js'

import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { getVideo } from '../../src/index.js'
import { MuxClient } from '../../src/providers/mux/client.js'
import { muxVideo, type MuxVideoProvider } from '../../src/providers/mux/provider.js'
import { setupMuxPayload, SLUG } from '../helpers/payload.js'

const tokenId = process.env.MUX_TOKEN_ID
const tokenSecret = process.env.MUX_TOKEN_SECRET
const enabled = Boolean(tokenId && tokenSecret)
const CREATOR = 'payload-video-streaming-test'
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const LARGE = readFileSync(path.join(fixtures, 'sample-4s-large.mp4'))
const PUBLIC_SAMPLE =
  process.env.VIDEO_LIVE_IMPORT_URL || 'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'
/** A public audio file (an MP3 on GitHub, which answers HEAD and range requests) for the audio track tests. */
const PUBLIC_AUDIO = process.env.VIDEO_LIVE_AUDIO_URL || 'https://raw.githubusercontent.com/mdn/webaudio-examples/main/audio-basics/outfoxing.mp3'
const SMALL = readFileSync(path.join(fixtures, 'sample-2s.mp4'))
/** A public WebVTT file Mux can fetch (the plugin's own caption URLs need a public server). */
const PUBLIC_VTT = process.env.VIDEO_LIVE_VTT_URL

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Mux's CDN may need a moment after a playback id or rendition changes. */
const pollStatus = async (url: string, expected: number[], timeoutMs = 120_000): Promise<number> => {
  const start = Date.now()
  let status = 0
  while (Date.now() - start < timeoutMs) {
    status = (await fetch(url, { cache: 'no-store' })).status
    if (expected.includes(status)) {
      return status
    }
    await sleep(3000)
  }
  return status
}

describe.skipIf(!enabled)('live Mux', () => {
  const assets = new Set<string>()
  const uploads = new Set<string>()
  let client: MuxClient
  let createdKeyId: null | string = null
  let options: MuxVideoOptions
  let mux: MuxVideoProvider
  let readyAssetId: string

  const waitReady = async (assetId: string, timeoutMs = 300_000): Promise<MuxAsset> => {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
      const asset = await client.getAsset(assetId)
      if (asset.status === 'errored') {
        throw new Error(`Asset ${assetId} failed: ${asset.errors?.type} ${asset.errors?.messages?.join('; ')}`)
      }
      if (asset.status === 'ready') {
        return asset
      }
      await sleep(3000)
    }
    throw new Error(`Asset ${assetId} not ready after ${timeoutMs}ms`)
  }

  beforeAll(async () => {
    client = new MuxClient({ tokenId: tokenId!, tokenSecret: tokenSecret! })
    let signingKey = process.env.MUX_SIGNING_KEY_ID && process.env.MUX_SIGNING_KEY_PRIVATE
      ? { keyId: process.env.MUX_SIGNING_KEY_ID, privateKey: process.env.MUX_SIGNING_KEY_PRIVATE }
      : undefined
    if (!signingKey) {
      const key = await client.createSigningKey()
      createdKeyId = key.id
      signingKey = { keyId: key.id, privateKey: key.private_key! }
    }
    options = { signingKey, tokenId: tokenId!, tokenSecret: tokenSecret!, upload: { serverUploadTimeoutMs: 120_000, test: true } }
    mux = muxVideo(options)
  })

  afterAll(async () => {
    for (const id of uploads) {
      await client.cancelUpload(id).catch(() => undefined)
    }
    for (const id of assets) {
      await client.deleteAsset(id).catch(() => undefined)
    }
    if (createdKeyId) {
      await client.deleteSigningKey(createdKeyId).catch(() => undefined)
    }
  })

  it('uploads through a direct upload URL in Content-Range chunks, then resolves the asset', async () => {
    const upload = await mux.createDirectUpload({ creator: CREATOR, signedPlayback: false, size: LARGE.length, title: 'live chunked' })
    uploads.add(upload.ref.uploadId!)
    expect(upload.protocol).toBe('put-chunked')
    if (upload.protocol !== 'put-chunked') {
      return
    }
    await new ChunkedUpload({ chunkSize: 256 * 1024, file: new Blob([LARGE]), url: upload.url }).start()
    let resolved = await mux.resolveUpload(upload.ref.uploadId!)
    for (let i = 0; i < 40 && !resolved?.assetId; i++) {
      await sleep(3000)
      resolved = await mux.resolveUpload(upload.ref.uploadId!)
    }
    expect(resolved?.assetId).toBeTruthy()
    assets.add(resolved!.assetId!)
    const asset = await waitReady(resolved!.assetId!)
    expect(asset).toMatchObject({ meta: { creator_id: CREATOR, title: 'live chunked' }, upload_id: upload.ref.uploadId })
    readyAssetId = asset.id
  })

  it('plays public videos, then only with tokens once signing is switched on', async () => {
    const neutral = (await mux.getAsset({ assetId: readyAssetId }))!
    const open = await mux.playback({ assetId: readyAssetId, playbackId: neutral.playbackId, signedPlayback: false }, { allowNetwork: false, expiresIn: 600, sign: true })
    expect(await pollStatus(open.urls!.hls, [200])).toBe(200)
    expect(await pollStatus(open.urls!.thumbnail, [200])).toBe(200)

    const signed = (await mux.updateAsset({ assetId: readyAssetId }, { signedPlayback: true }))!
    expect(signed.signedPlayback).toBe(true)
    expect(signed.playbackId).not.toBe(neutral.playbackId)
    const result = await mux.playback({ assetId: readyAssetId, playbackId: signed.playbackId, signedPlayback: true }, { allowNetwork: false, expiresIn: 600, sign: true })
    for (const url of [result.urls!.hls, result.urls!.thumbnail, result.urls!.animated!]) {
      expect(await pollStatus(url, [200]), url).toBe(200)
    }
    expect(await pollStatus(result.urls!.hls.split('?')[0]!, [403])).toBe(403)
    // The thumbnail token is refused for the stream (one audience per token).
    const thumbToken = new URL(result.urls!.thumbnail).searchParams.get('token')
    expect(await pollStatus(`${result.urls!.hls.split('?')[0]}?token=${thumbToken}`, [403])).toBe(403)
    // The old public playback id is gone.
    expect(await pollStatus(open.urls!.hls, [404, 412, 403])).not.toBe(200)
  })

  it('creates and removes static renditions', async () => {
    await mux.downloads.create({ assetId: readyAssetId }, 'default')
    let downloads = await mux.downloads.list({ assetId: readyAssetId })
    for (let i = 0; i < 60 && downloads.default?.status !== 'ready'; i++) {
      await sleep(5000)
      downloads = await mux.downloads.list({ assetId: readyAssetId })
    }
    expect(downloads.default?.status).toBe('ready')
    await mux.downloads.remove({ assetId: readyAssetId }, 'default')
    expect((await mux.downloads.list({ assetId: readyAssetId })).default).toBeUndefined()
  })

  it.skipIf(!PUBLIC_VTT)('adds a caption track from a URL and deletes it', async () => {
    const track = await mux.captions.upload!({ assetId: readyAssetId }, 'en', '', { publicUrl: async () => PUBLIC_VTT! })
    expect(track).toMatchObject({ language: 'en' })
    let captions = await mux.captions.list({ assetId: readyAssetId })
    for (let i = 0; i < 40 && captions[0]?.status !== 'ready'; i++) {
      await sleep(3000)
      captions = await mux.captions.list({ assetId: readyAssetId })
    }
    expect(captions).toMatchObject([{ language: 'en', status: 'ready' }])
    await mux.captions.remove({ assetId: readyAssetId }, 'en')
  })

  it('adds an alternate audio track from a URL: it reaches the HLS manifest, can be renamed and deleted', async () => {
    // A video with its own audio (the chunked-upload fixture has none).
    const uploaded = await mux.uploadFile({ creator: CREATOR, file: SMALL, signedPlayback: false, title: 'live audio tracks' })
    assets.add(uploaded.assetId)
    const ref = { assetId: uploaded.assetId }
    await waitReady(uploaded.assetId)
    const added = await mux.audioTracks.add(ref, { label: 'Live Español', language: 'es', url: PUBLIC_AUDIO })
    expect(added).toMatchObject({ default: false, label: 'Live Español', language: 'es', status: 'processing' })
    let tracks = await mux.audioTracks.list(ref)
    for (let i = 0; i < 60 && tracks[0]?.status !== 'ready'; i++) {
      await sleep(5000)
      tracks = await mux.audioTracks.list(ref)
    }
    // The primary (uploaded) audio isn't listed.
    expect(tracks).toEqual([{ default: false, id: added.id, label: 'Live Español', language: 'es', status: 'ready' }])
    await expect(mux.audioTracks.add(ref, { label: 'Live Español', language: 'es', url: PUBLIC_AUDIO })).rejects.toThrow(/not unique/)

    const neutral = (await mux.getAsset(ref))!
    const { urls } = await mux.playback({ assetId: ref.assetId, playbackId: neutral.playbackId, signedPlayback: false }, { allowNetwork: false, expiresIn: 600, sign: true })
    expect(await pollStatus(urls!.hls, [200])).toBe(200)
    const audioLines = async () => (await (await fetch(urls!.hls, { cache: 'no-store' })).text()).split('\n').filter((l) => l.includes('TYPE=AUDIO'))
    const before = await audioLines()
    expect(before.some((l) => l.includes('NAME="Live Español"') && l.includes('LANGUAGE="es"') && !l.includes('DEFAULT=YES'))).toBe(true)
    expect(before.some((l) => l.includes('DEFAULT=YES'))).toBe(true)

    expect(await mux.audioTracks.update!(ref, added.id, { label: 'Live ES' })).toMatchObject({ label: 'Live ES' })
    let renamed = false
    for (let i = 0; i < 20 && !renamed; i++) {
      renamed = (await audioLines()).some((l) => l.includes('NAME="Live ES"'))
      if (!renamed) await sleep(6000)
    }
    console.log(`[live] Mux manifest shows the renamed audio track within 2 minutes: ${renamed}`)

    await mux.audioTracks.remove(ref, added.id)
    expect(await mux.audioTracks.list(ref)).toEqual([])
  })

  it('lists assets page by page and finds the test asset', async () => {
    let cursor: string | undefined
    let found = false
    for (let page = 0; page < 20 && !found; page++) {
      const result = await mux.listAssets({ creator: CREATOR, cursor })
      found = result.assets.some((a) => a.assetId === readyAssetId)
      if (!result.next) {
        break
      }
      cursor = result.next
    }
    expect(found).toBe(true)
  })

  it('runs through Payload: import by URL, sync to ready, delete with the document', async () => {
    const ctx = await setupMuxPayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: { ...options, apiBaseUrl: undefined, delivery: undefined },
    })
    try {
      const doc = await getVideo(ctx.payload).importFromUrl({ data: { title: 'live import' }, url: PUBLIC_SAMPLE })
      assets.add(doc.assetId!)
      await waitReady(doc.assetId!)
      const synced = await getVideo(ctx.payload).sync(doc.id)
      expect(synced).toMatchObject({ provider: 'mux', readyToStream: true, status: 'ready' })
      expect(synced.duration).toBeGreaterThan(5)
      await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
      await expect(client.getAsset(doc.assetId!)).rejects.toMatchObject({ status: 404 })
    } finally {
      await ctx.cleanup()
    }
  })

  it('burns a watermark into an upload as an overlay input', async () => {
    const watermarkUrl =
      process.env.VIDEO_LIVE_WATERMARK_URL || 'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png'
    const ctx = await setupMuxPayload({
      pluginOptions: { upload: { creator: () => CREATOR }, watermarks: true },
      providerOptions: { ...options, apiBaseUrl: undefined, delivery: undefined },
    })
    try {
      const watermark = (await ctx.payload.create({
        collection: 'video-watermarks' as never,
        data: { margin: 3, name: 'payload-video-streaming-test watermark', opacity: 70, position: 'bottom-right', scale: 20, url: watermarkUrl } as never,
        overrideAccess: true,
      })) as unknown as { id: number | string }
      const doc = await getVideo(ctx.payload).uploadFile({ data: { title: 'live watermark' }, file: LARGE, filename: 'wm.mp4', watermark: watermark.id })
      assets.add(doc.assetId!)
      expect(doc.watermark).toBe(watermark.id)
      const asset = await waitReady(doc.assetId!)
      // Mux doesn't return inputs on the asset; the upload it came from keeps them (normalized).
      const upload = await client.getUpload(asset.upload_id!)
      expect(upload.new_asset_settings?.inputs).toEqual([
        {
          overlay_settings: {
            horizontal_align: 'right',
            horizontal_margin: expect.stringMatching(/^3(\.0+)?%$/),
            opacity: expect.stringMatching(/^70(\.0+)?%$/),
            vertical_align: 'bottom',
            vertical_margin: expect.stringMatching(/^3(\.0+)?%$/),
            width: expect.stringMatching(/^20(\.0+)?%$/),
          },
          url: watermarkUrl,
        },
      ])
      await ctx.payload.delete({ id: doc.id, collection: SLUG, overrideAccess: true })
      await expect(client.getAsset(doc.assetId!)).rejects.toMatchObject({ status: 404 })
      assets.delete(doc.assetId!)
    } finally {
      await ctx.cleanup()
    }
  })
})
