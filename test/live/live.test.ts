/**
 * Live tests against a real Cloudflare Stream account (CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_STREAM_API_TOKEN).
 * Skipped automatically without credentials. Every video is tagged with creator=payload-video-streaming-test
 * and deleted in teardown (`npm run cleanup:live` is a safety net).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { StreamVideo } from '../../src/providers/cloudflare/types.js'

import { getVideo } from '../../src/index.js'
import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { cloudflareStream } from '../../src/providers/cloudflare/provider.js'
import { signStreamToken } from '../../src/providers/cloudflare/signing.js'
import { buildPlaybackUrls, extractCustomerCode } from '../../src/providers/cloudflare/urls.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const apiToken = process.env.CLOUDFLARE_STREAM_API_TOKEN
const enabled = Boolean(accountId && apiToken)
const CREATOR = 'payload-video-streaming-test'
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const SMALL = readFileSync(path.join(fixtures, 'sample-2s.mp4'))
const LARGE = readFileSync(path.join(fixtures, 'sample-4s-large.mp4'))
const VTT = readFileSync(path.join(fixtures, 'sample.en.vtt'), 'utf8')
// A public 10s sample video (origin supports HEAD + range requests, which Cloudflare requires).
const PUBLIC_SAMPLE =
  process.env.VIDEO_LIVE_IMPORT_URL ||
  'https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4'

/** A public audio file (an MP3 on GitHub, which answers HEAD and range requests) for the audio track tests. */
const PUBLIC_AUDIO = process.env.VIDEO_LIVE_AUDIO_URL || 'https://raw.githubusercontent.com/mdn/webaudio-examples/main/audio-basics/outfoxing.mp3'

/** Edge caches may serve the previous state for a few seconds after a settings change. */
const pollStatus = async (url: string, expected: number[], timeoutMs = 90_000): Promise<number> => {
  const start = Date.now()
  let status = 0
  while (Date.now() - start < timeoutMs) {
    status = (await fetch(url, { cache: 'no-store' })).status
    if (expected.includes(status)) {
      return status
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
  return status
}

const created = new Set<string>()
let client: StreamClient

const waitReady = async (uid: string, timeoutMs = 300_000): Promise<StreamVideo> => {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const video = await client.getVideo(uid)
    if (video.status?.state === 'error') {
      throw new Error(`Video ${uid} failed: ${video.status.errorReasonCode} ${video.status.errorReasonText}`)
    }
    if (video.readyToStream) {
      return video
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
  throw new Error(`Video ${uid} not ready after ${timeoutMs}ms`)
}

describe.skipIf(!enabled)('live Cloudflare Stream', () => {
  let customerCode: string
  let readyUID: string

  beforeAll(() => {
    client = new StreamClient({ accountId: accountId!, apiToken: apiToken! })
  })

  afterAll(async () => {
    for (const uid of created) {
      await client.deleteVideo(uid).catch(() => undefined)
    }
  })

  it('reads storage usage (token has Stream access)', async () => {
    const usage = await client.storageUsage()
    expect(usage.totalStorageMinutesLimit).toBeGreaterThan(0)
  })

  it('direct creator upload (basic POST, as a browser would) → ready → HLS manifest is served', async () => {
    const { uid, uploadURL } = await client.createDirectUpload({
      creator: CREATOR,
      maxDurationSeconds: 60,
      meta: { name: 'payload-video-streaming live: direct' },
    })
    created.add(uid)
    const form = new FormData()
    form.append('file', new Blob([SMALL], { type: 'video/mp4' }), 'sample-2s.mp4')
    const res = await fetch(uploadURL, { body: form, method: 'POST' })
    expect(res.status).toBe(200)

    const video = await waitReady(uid)
    expect(video.duration).toBeGreaterThan(1)
    expect(video.creator).toBe(CREATOR)
    customerCode = extractCustomerCode(video.playback?.hls) ?? extractCustomerCode(video.preview)!
    expect(customerCode).toBeTruthy()
    readyUID = uid

    const urls = buildPlaybackUrls(customerCode, uid)
    expect(urls.hls).toBe(video.playback?.hls)
    const manifest = await fetch(urls.hls)
    expect(manifest.status).toBe(200)
    expect(await manifest.text()).toContain('#EXTM3U')
    expect((await fetch(urls.thumbnail)).status).toBe(200)
  })

  it('resumable tus upload with tus-js-client (Location + stream-media-id)', async () => {
    const { location, uid } = await client.createTusUpload({
      creator: CREATOR,
      maxDurationSeconds: 60,
      name: 'payload-video-streaming live: tus',
      uploadLength: LARGE.length,
    })
    created.add(uid)
    expect(location).toMatch(/^https:\/\//)
    await new Promise<void>((resolve, reject) => {
      new tus.Upload(LARGE, {
        chunkSize: 5 * 1024 * 1024,
        onError: reject,
        onSuccess: () => resolve(),
        retryDelays: [0, 1000, 3000],
        uploadSize: LARGE.length,
        uploadUrl: location,
      }).start()
    })
    const video = await waitReady(uid)
    expect(video.meta?.name).toBe('payload-video-streaming live: tus')
  })

  it('custom meta can be set on a tus upload before any bytes arrive', async () => {
    const { uid } = await client.createTusUpload({
      creator: CREATOR,
      maxDurationSeconds: 60,
      name: 'payload-video-streaming live: tus meta',
      uploadLength: 1024,
    })
    created.add(uid)
    const meta = { campaign: 'spring', name: 'payload-video-streaming live: tus meta' }
    const updated = await client.updateVideo(uid, { meta })
    expect(updated.meta).toMatchObject(meta)
    const video = await client.getVideo(uid)
    expect(video.status?.state).toBe('pendingupload')
    expect(video.meta).toMatchObject(meta)
    await client.deleteVideo(uid)
    created.delete(uid)
  })

  it('server upload (≤200MB) is created with its settings: one direct upload, no update afterwards', async () => {
    const requests: string[] = []
    const recording = new StreamClient({
      accountId: accountId!,
      apiToken: apiToken!,
      fetch: (input, init) => {
        requests.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname.replace(/^.*\/stream/, '/stream')}`)
        return fetch(input, init)
      },
    })
    const video = await recording.uploadFile(SMALL, {
      creator: CREATOR,
      filename: 'sample-2s.mp4',
      maxDurationSeconds: 60,
      meta: { campaign: 'spring', name: 'payload-video-streaming live: server upload' },
      requireSignedURLs: true,
      thumbnailTimestampPct: 0.25,
    })
    created.add(video.uid)
    expect(video).toMatchObject({
      creator: CREATOR,
      maxDurationSeconds: 60,
      meta: { campaign: 'spring', name: 'payload-video-streaming live: server upload' },
      requireSignedURLs: true,
      thumbnailTimestampPct: 0.25,
    })
    expect(requests.filter((r) => r.startsWith('POST /stream'))).toEqual(['POST /stream/direct_upload'])
    // The file part is named after the video (no extension): Cloudflare still processes it.
    expect((await waitReady(video.uid)).meta?.name).toBe('payload-video-streaming live: server upload')
    await client.deleteVideo(video.uid)
    created.delete(video.uid)
  })

  it('server-side upload from URL (copy)', async () => {
    const video = await client.uploadFromUrl({
      creator: CREATOR,
      input: PUBLIC_SAMPLE,
      meta: { name: 'payload-video-streaming live: copy' },
    })
    created.add(video.uid)
    expect(['downloading', 'queued', 'inprogress', 'ready']).toContain(video.status?.state)
    const ready = await waitReady(video.uid)
    expect(ready.duration).toBeGreaterThan(5)
    await client.deleteVideo(video.uid)
    created.delete(video.uid)
  })

  it('signed URLs: unsigned access blocked; self-signed and API tokens work', async () => {
    expect(readyUID).toBeTruthy()
    await client.updateVideo(readyUID, { requireSignedURLs: true })
    expect([401, 403]).toContain(await pollStatus(buildPlaybackUrls(customerCode, readyUID).hls, [401, 403]))

    const key = await client.createSigningKey()
    try {
      expect(key.pem).toBeTruthy()
      const token = signStreamToken({ expiresIn: 300, keyId: key.id, pem: key.pem!, videoUID: readyUID })
      // Newly created keys can take a moment to propagate
      expect(await pollStatus(buildPlaybackUrls(customerCode, token).hls, [200])).toBe(200)

      const blocked = signStreamToken({
        accessRules: [{ action: 'block', type: 'any' }],
        expiresIn: 300,
        keyId: key.id,
        pem: key.pem!,
        videoUID: readyUID,
      })
      expect([401, 403]).toContain(await pollStatus(buildPlaybackUrls(customerCode, blocked).hls, [401, 403]))

      const apiToken = await client.createToken(readyUID, { exp: Math.floor(Date.now() / 1000) + 300 })
      expect(await pollStatus(buildPlaybackUrls(customerCode, apiToken).hls, [200])).toBe(200)
    } finally {
      await client.deleteSigningKey(key.id)
      await client.updateVideo(readyUID, { requireSignedURLs: false })
    }
  })

  it('captions: upload VTT, list, read, delete', async () => {
    const caption = await client.uploadCaption(readyUID, 'en', VTT)
    expect(caption.language).toBe('en')
    const list = await client.listCaptions(readyUID)
    expect(list.map((c) => c.language)).toContain('en')
    expect(await client.getCaptionVtt(readyUID, 'en')).toContain('WEBVTT')
    await client.deleteCaption(readyUID, 'en')
    expect((await client.listCaptions(readyUID)).map((c) => c.language)).not.toContain('en')
  })

  it('captions: AI generation is accepted and finishes processing', async () => {
    const generated = await client.generateCaption(readyUID, 'en')
    expect(generated.language).toBe('en')
    expect(generated.generated).toBe(true)
    const start = Date.now()
    let status = generated.status
    while (status === 'inprogress' && Date.now() - start < 300_000) {
      await new Promise((r) => setTimeout(r, 5000))
      status = (await client.listCaptions(readyUID)).find((c) => c.language === 'en')?.status
    }
    // The fixture is a sine tone (no speech), so Cloudflare may legitimately finish with an error;
    // what matters is that the request is accepted and processing completes.
    console.log(`[live] AI caption generation finished with status: ${status}`)
    expect(['ready', 'error']).toContain(status)
    await client.deleteCaption(readyUID, 'en').catch(() => undefined)
  })

  it('audio tracks: add from a URL, HLS manifest, rename, default, delete', async () => {
    const stream = cloudflareStream({ accountId: accountId!, apiToken: apiToken! })
    const ref = { assetId: readyUID }
    const first = await stream.audioTracks.add(ref, { label: 'Live ES', url: PUBLIC_AUDIO })
    expect(first).toMatchObject({ default: false, label: 'Live ES', status: 'processing' })
    const second = await stream.audioTracks.add(ref, { label: 'Live FR', url: PUBLIC_AUDIO })
    let tracks = await stream.audioTracks.list(ref)
    for (let i = 0; i < 60 && tracks.some((t) => t.status !== 'ready'); i++) {
      await new Promise((r) => setTimeout(r, 5000))
      tracks = await stream.audioTracks.list(ref)
    }
    expect(tracks.map((t) => [t.label, t.status]).sort()).toEqual([
      ['Live ES', 'ready'],
      ['Live FR', 'ready'],
    ])

    const hls = buildPlaybackUrls(customerCode, readyUID).hls
    const audioLines = async () => (await (await fetch(hls, { cache: 'no-store' })).text()).split('\n').filter((l) => l.includes('TYPE=AUDIO'))
    let lines: string[] = []
    for (let i = 0; i < 20 && !lines.some((l) => l.includes('NAME="Live ES"')); i++) {
      lines = await audioLines()
      if (!lines.some((l) => l.includes('NAME="Live ES"'))) await new Promise((r) => setTimeout(r, 5000))
    }
    // The video's own audio is the default rendition, named "original".
    expect(lines.some((l) => l.includes('NAME="original"') && l.includes('DEFAULT=YES'))).toBe(true)
    expect(lines.some((l) => l.includes('NAME="Live ES"') && l.includes('DEFAULT=NO'))).toBe(true)

    expect(await stream.audioTracks.update!(ref, first.id, { label: 'Live Español' })).toMatchObject({ label: 'Live Español' })
    expect(await stream.audioTracks.update!(ref, first.id, { default: true })).toMatchObject({ default: true })
    // `default: false` is ignored: a default can only move to another track.
    expect(await stream.audioTracks.update!(ref, first.id, { default: false as never })).toMatchObject({ default: true })
    let defaultInManifest = false
    for (let i = 0; i < 20 && !defaultInManifest; i++) {
      defaultInManifest = (await audioLines()).some((l) => l.includes('NAME="Live Español"') && l.includes('DEFAULT=YES'))
      if (!defaultInManifest) await new Promise((r) => setTimeout(r, 6000))
    }
    console.log(`[live] Cloudflare manifest marks the new default audio track within 2 minutes: ${defaultInManifest}`)
    await expect(stream.audioTracks.remove(ref, first.id)).rejects.toThrow(/default/)
    await stream.audioTracks.remove(ref, second.id)
    expect((await stream.audioTracks.list(ref)).map((t) => t.label)).toEqual(['Live Español'])
    // The default track goes with the video (deleted in teardown).
  })

  it('downloads: create MP4, read status, delete', async () => {
    const createdDl = await client.createDownload(readyUID)
    expect(['inprogress', 'ready']).toContain(createdDl.default?.status)
    const state = await client.getDownloads(readyUID)
    expect(state.default).toBeDefined()
    await client.deleteDownload(readyUID)
  })

  it('webhook configuration is readable (registration only with VIDEO_LIVE_ALLOW_WEBHOOK=true)', async () => {
    const existing = await client.getWebhook()
    if (process.env.VIDEO_LIVE_ALLOW_WEBHOOK !== 'true') {
      expect(existing === null || typeof existing.notificationUrl === 'string').toBe(true)
      return
    }
    // Only one webhook per account: restore whatever was there before.
    const set = await client.setWebhook('https://example.com/api/videos/webhook/cloudflare')
    expect(set.secret).toBeTruthy()
    if (existing) {
      await client.setWebhook(existing.notificationUrl)
    } else {
      await client.deleteWebhook()
    }
  })

  it('surfaces API errors clearly (unknown video → 404)', async () => {
    await expect(client.getVideo('00000000000000000000000000000000')).rejects.toMatchObject({ isNotFound: true })
  })
})

describe.skipIf(!enabled)('live plugin end-to-end (Payload + real Cloudflare)', () => {
  let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>

  beforeAll(async () => {
    ctx = await setupCloudflarePayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      // The real account instead of the fake.
      providerOptions: { accountId: accountId!, apiBaseUrl: undefined, apiToken: apiToken!, deliveryBaseUrl: undefined, upload: { maxDurationSeconds: 60 } },
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
    // This block's videos are not covered by the first block's teardown (it runs earlier).
    for (const uid of created) {
      await client?.deleteVideo(uid).catch(() => undefined)
    }
  })

  it('upload via endpoint → browser upload → sync → signed playback → delete removes it from Cloudflare', async () => {
    const res = await ctx.api('POST', `/${SLUG}/upload`, {
      as: 'editor',
      body: { filename: 'live.mp4', size: SMALL.length, title: 'payload-video-streaming live: plugin' },
    })
    expect(res.status).toBe(201)
    const result = (await res.json()) as { assetId: string; id: number | string; upload: { protocol: string; url: string } }
    const upload = { id: result.id, uid: result.assetId }
    created.add(upload.uid)
    expect(result.upload.protocol).toBe('post')

    const form = new FormData()
    form.append('file', new Blob([SMALL], { type: 'video/mp4' }), 'live.mp4')
    expect((await fetch(result.upload.url, { body: form, method: 'POST' })).status).toBe(200)

    client ??= new StreamClient({ accountId: accountId!, apiToken: apiToken! })
    await waitReady(upload.uid)
    const synced = (await (await ctx.api('POST', `/${SLUG}/${upload.id}/sync`, { as: 'editor' })).json()) as any
    expect(synced.doc).toMatchObject({ assetId: upload.uid, provider: 'cloudflare', readyToStream: true, status: 'ready' })
    expect(synced.doc.duration).toBeGreaterThan(1)

    // Public playback (customer code auto-discovered)
    const pub = (await (await ctx.api('GET', `/${SLUG}/${upload.id}/playback`)).json()) as any
    expect((await fetch(pub.urls.hls)).status).toBe(200)

    // Turn on the provider's signedPlayback (one setting for all its videos) and apply it to existing videos
    ;(ctx.provider.options as { signedPlayback?: boolean }).signedPlayback = true
    expect((await getVideo(ctx.payload).applySigning()).updated).toBeGreaterThanOrEqual(1)
    expect((await client.getVideo(upload.uid)).requireSignedURLs).toBe(true)
    expect([401, 403]).toContain(await pollStatus(pub.urls.hls, [401, 403]))

    // Signed playback via the plugin (Cloudflare /token fallback, no signing key configured)
    const signed = (await (await ctx.api('GET', `/${SLUG}/${upload.id}/playback`)).json()) as any
    expect(signed.signed).toBe(true)
    expect(await pollStatus(signed.urls.hls, [200])).toBe(200)

    // A provider with a self-signing key
    const key = await client.createSigningKey()
    try {
      const signing = cloudflareStream({ accountId: accountId!, apiToken: apiToken!, signingKey: { keyId: key.id, pem: key.pem } })
      const service = getVideo(ctx.payload)
      const doc = await service.findDoc(upload.id, await (await import('../../src/utils/localReq.js')).createLocalRequest(ctx.payload))
      const selfSigned = await signing.playback({ assetId: doc.assetId!, signedPlayback: true }, { allowNetwork: false, expiresIn: 300, sign: true })
      expect(await pollStatus(selfSigned.urls!.hls, [200])).toBe(200)
    } finally {
      await client.deleteSigningKey(key.id)
    }

    // Delete the document → video deleted from Cloudflare
    expect((await ctx.api('DELETE', `/${SLUG}/${upload.id}`, { as: 'admin' })).status).toBe(200)
    await expect(client.getVideo(upload.uid)).rejects.toMatchObject({ isNotFound: true })
    created.delete(upload.uid)
  })

  it('adoptExisting + syncPending: an untracked Cloudflare video is adopted and settled without webhooks', async () => {
    client ??= new StreamClient({ accountId: accountId!, apiToken: apiToken! })
    const creator = `${CREATOR}-adopt-${Date.now()}`
    const direct = await client.createDirectUpload({ creator, maxDurationSeconds: 60, meta: { name: 'payload-video-streaming live: adopt' } })
    created.add(direct.uid)
    const form = new FormData()
    form.append('file', new Blob([SMALL], { type: 'video/mp4' }), 'adopt.mp4')
    expect((await fetch(direct.uploadURL, { body: form, method: 'POST' })).status).toBe(200)

    const service = getVideo(ctx.payload)
    expect(await service.adoptExisting({ creator })).toEqual({ created: 1, skipped: 0 })
    expect(await service.adoptExisting({ creator })).toEqual({ created: 0, skipped: 1 })
    const { docs } = await ctx.payload.find({
      collection: SLUG,
      overrideAccess: true,
      where: { assetId: { equals: direct.uid } },
    })
    // Title comes from Cloudflare's meta.name (a basic upload sets it to the file name).
    expect(docs[0]).toMatchObject({ title: (await client.getVideo(direct.uid)).meta?.name })

    const deadline = Date.now() + 300_000
    let doc = docs[0] as any
    while (!doc.readyToStream && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000))
      await service.syncPending()
      doc = await ctx.payload.findByID({ id: doc.id, collection: SLUG, overrideAccess: true })
    }
    expect(doc).toMatchObject({ readyToStream: true, status: 'ready' })

    expect((await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })).status).toBe(200)
    await expect(client.getVideo(direct.uid)).rejects.toMatchObject({ isNotFound: true })
    created.delete(direct.uid)
  })
})

/** A public PNG the providers can download (override with VIDEO_LIVE_WATERMARK_URL). */
const WATERMARK_URL =
  process.env.VIDEO_LIVE_WATERMARK_URL || 'https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png'

describe.skipIf(!enabled)('live watermarks (Payload + real Cloudflare)', () => {
  let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
  const profiles = new Set<string>()

  beforeAll(async () => {
    client ??= new StreamClient({ accountId: accountId!, apiToken: apiToken! })
    ctx = await setupCloudflarePayload({
      pluginOptions: { upload: { creator: () => CREATOR }, watermarks: true },
      providerOptions: { accountId: accountId!, apiBaseUrl: undefined, apiToken: apiToken!, deliveryBaseUrl: undefined, upload: { maxDurationSeconds: 60 } },
    })
  })
  afterAll(async () => {
    await ctx?.cleanup()
    for (const uid of created) {
      await client.deleteVideo(uid).catch(() => undefined)
    }
    for (const uid of profiles) {
      await client.deleteWatermark(uid).catch(() => undefined)
    }
  })

  it('a watermark becomes a Cloudflare profile, is burned into an upload, and is deleted with its document', async () => {
    const res = await ctx.api('POST', '/video-watermarks', {
      as: 'editor',
      body: { margin: 3, name: 'payload-video-streaming-test watermark', opacity: 70, position: 'bottom-right', scale: 20, url: WATERMARK_URL },
    })
    expect(res.status).toBe(201)
    const watermark = ((await res.json()) as any).doc
    const uid = watermark.profiles.cloudflare.id as string
    profiles.add(uid)
    expect(await client.getWatermark(uid)).toMatchObject({ downloadedFrom: WATERMARK_URL, opacity: 0.7, padding: 0.03, position: 'lowerRight', scale: 0.2 })

    const doc = await getVideo(ctx.payload).uploadFile({
      data: { title: 'payload-video-streaming live: watermark' },
      file: SMALL,
      filename: 'wm.mp4',
      watermark: watermark.id,
    })
    created.add(doc.assetId!)
    expect(doc.watermark).toBe(watermark.id)
    const video = await waitReady(doc.assetId!)
    expect(video.watermark).toMatchObject({ position: 'lowerRight', uid })

    // Deleting the profile leaves the encoded video as it is.
    expect((await ctx.api('DELETE', `/video-watermarks/${watermark.id}`, { as: 'editor' })).status).toBe(200)
    await expect(client.getWatermark(uid)).rejects.toMatchObject({ isNotFound: true })
    profiles.delete(uid)
    expect((await client.getVideo(doc.assetId!)).readyToStream).toBe(true)

    expect((await ctx.api('DELETE', `/${SLUG}/${doc.id}`, { as: 'admin' })).status).toBe(200)
    await expect(client.getVideo(doc.assetId!)).rejects.toMatchObject({ isNotFound: true })
    created.delete(doc.assetId!)
  })
})
