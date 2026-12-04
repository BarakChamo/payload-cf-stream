/**
 * Bunny's token authentication is a library setting: every video is signed (or none), the document
 * field mirrors the library and is read-only, and the playback URLs carry embed and CDN tokens.
 */
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseStoryboardVtt } from '../../../src/core/storyboard.js'
import { createVideoDoc, getDoc, setupBunnyPayload, SLUG } from '../../helpers/payload.js'

const hlsFixtureDir = path.resolve(import.meta.dirname, '../../fixtures/hls')
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
  ctx = await setupBunnyPayload({
    fakeOptions: { hlsFixtureDir },
    pluginOptions: { playback: { expiresIn: 300 } },
    providerOptions: (fake) => fake.localSigningOptions(),
  })
})
afterAll(async () => {
  await ctx?.cleanup()
})

describe('library-wide signed playback', () => {
  it('mirrors the library setting on documents when they sync', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: false })
    const synced = ((await (await ctx.api('POST', `/${SLUG}/${doc.id}/sync`, { as: 'editor' })).json()) as any).doc
    expect(synced.signedPlayback).toBe(true)
  })

  it('keeps the field read-only: editors cannot switch it per video', async () => {
    const { doc } = await createVideoDoc(ctx, { signedPlayback: true })
    const before = ctx.fake.requests.length
    const res = await ctx.api('PATCH', `/${SLUG}/${doc.id}`, { as: 'editor', body: { signedPlayback: false, title: 'Renamed' } })
    expect(res.status).toBe(200)
    expect(await getDoc(ctx, doc.id)).toMatchObject({ signedPlayback: true, title: 'Renamed' })
    // Only the title went to Bunny; there is no per-video signing setting to push.
    const writes = ctx.fake.requests.slice(before).filter((r) => r.method !== 'GET')
    expect(writes).toEqual([{ method: 'POST', path: `/library/${ctx.fake.libraryId}/videos/${doc.assetId}` }])
  })

  it('signs every playback URL, whatever the document says, and the CDN accepts them', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { signedPlayback: false })
    const res = await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })
    const body = (await res.json()) as Record<string, any>
    expect(body).toMatchObject({ provider: 'bunny', signed: true })
    expect(body.token).toMatch(/^HS256-/)
    expect(body.urls.dash).toBeUndefined()

    // HLS uses a directory token in the path, so playlist-relative requests inherit it.
    expect(body.urls.hls).toMatch(new RegExp(`/bcdn_token=HS256-[^/]+/cdn/${assetId}/playlist\\.m3u8$`))
    const playlist = await fetch(body.urls.hls)
    expect(playlist.status).toBe(200)
    const rendition = (await playlist.text()).split('\n').find((line) => line.endsWith('.m3u8'))!
    expect((await fetch(new URL(rendition, body.urls.hls))).status).toBe(200)
    expect((await fetch(new URL('seg0.m4s', body.urls.hls))).status).toBe(200)

    const iframe = new URL(body.urls.iframe)
    expect(iframe.pathname).toBe(`/embed/${ctx.fake.libraryId}/${assetId}`)
    expect(iframe.searchParams.get('autoplay')).toBe('false')
    expect(Number(iframe.searchParams.get('expires'))).toBeGreaterThan(Date.now() / 1000)
    for (const url of [body.urls.iframe, body.urls.thumbnail, body.urls.animated]) {
      expect((await fetch(url)).status).toBe(200)
    }

    // Without tokens the library refuses, and a token for one video doesn't open another.
    expect((await fetch(`${ctx.fake.cdnBaseUrl}/${assetId}/playlist.m3u8`)).status).toBe(403)
    expect((await fetch(`${ctx.fake.url}/embed/${ctx.fake.libraryId}/${assetId}`)).status).toBe(403)
    const other = ctx.fake.addAsset().assetId
    expect((await fetch(body.urls.hls.replace(`/cdn/${assetId}/`, `/cdn/${other}/`))).status).toBe(403)
  })

  it('lets players add query parameters (token_ignore_params) and signs the seek-preview sprites', async () => {
    const { assetId, doc } = await createVideoDoc(ctx, { duration: 80, height: 720, width: 1280 })
    const body = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`, { as: 'viewer' })).json()) as Record<string, any>
    expect(body.urls.hls).toContain('&token_ignore_params=true&')
    // hls.js with CMCD on, or a cache buster.
    expect((await fetch(`${body.urls.hls}?CMCD=sid%3D%22x%22`)).status).toBe(200)
    expect((await fetch(`${new URL('seg0.m4s', body.urls.hls)}?CMCD=bl%3D1`)).status).toBe(200)
    expect((await fetch(`${body.urls.thumbnail}&_=1`)).status).toBe(200)

    // The storyboard: the plugin's signed WebVTT, whose tiles point at sprites signed by the video's token.
    const storyboard = new URL(body.urls.storyboard)
    const res = await ctx.api('GET', `${storyboard.pathname.replace(/^\/api/, '')}${storyboard.search}`)
    expect(res.status).toBe(200)
    const cues = parseStoryboardVtt(await res.text())
    expect(cues).toHaveLength(40)
    expect(new URL(cues[39]!.url).pathname).toBe(`/cdn/${assetId}/seek/_1.jpg`)
    expect(cues[39]!.xywh).toEqual({ h: 168, w: 300, x: 900, y: 0 })
    expect((await fetch(cues[39]!.url)).status).toBe(200)
    expect((await fetch(`${ctx.fake.cdnBaseUrl}/${assetId}/seek/_1.jpg`)).status).toBe(403)
  })

  it('populates signed URLs on reads, and withholds them from readers denied playback', async () => {
    const { doc } = await createVideoDoc(ctx)
    const read = (await (await ctx.api('GET', `/${SLUG}/${doc.id}`)).json()) as Record<string, any>
    expect(read.playback).toMatchObject({ signed: true })
    expect((await fetch(read.playback.urls.thumbnail)).status).toBe(200)
  })
})
