import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext, waitFor } from '../helpers/payload.js'

const SLUG = 'cf-stream-videos'
const VTT = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'
let ctx: TestContext

beforeAll(async () => {
  ctx = await setupTestPayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

const createDoc = async () => {
  const video = ctx.fake.addVideo()
  const doc = await ctx.payload.create({
    collection: SLUG,
    context: { cfStreamSkipSync: true },
    data: { readyToStream: true, status: 'ready', streamUID: video.uid, title: 'v' },
    overrideAccess: true,
  })
  return { doc, video }
}

const getDoc = (id: number | string) =>
  ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }) as Promise<Record<string, any>>

describe('captions', () => {
  it('uploads a VTT file (multipart) and mirrors captions onto the doc', async () => {
    const { doc, video } = await createDoc()
    const form = new FormData()
    form.append('file', new Blob([VTT], { type: 'text/vtt' }), 'en.vtt')
    const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, { as: 'editor', body: form })
    expect(res.status).toBe(200)
    expect(((await res.json()) as any).captions).toEqual([{ generated: false, label: 'en', language: 'en', status: 'ready' }])
    expect(ctx.fake.videos.get(video.uid)!.captions).toHaveLength(1)
    expect((await getDoc(doc.id)).captions).toMatchObject([{ language: 'en', status: 'ready' }])
  })

  it('accepts a raw text/vtt body', async () => {
    const { doc } = await createDoc()
    const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/pt-BR`, {
      as: 'editor',
      body: VTT,
      headers: { 'content-type': 'text/vtt' },
    })
    expect(res.status).toBe(200)
  })

  it('generates captions, lists and deletes them', async () => {
    const { doc } = await createDoc()
    const gen = await ctx.api('POST', `/${SLUG}/${doc.id}/captions/fr/generate`, { as: 'editor' })
    expect(gen.status).toBe(200)
    expect(((await gen.json()) as any).caption).toMatchObject({ generated: true, status: 'inprogress' })
    await waitFor(async () => {
      const list = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/captions`, { as: 'viewer' })).json()) as any
      return list.captions[0]?.status === 'ready'
    })
    const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/captions/fr`, { as: 'editor' })
    expect(((await del.json()) as any).captions).toEqual([])
    expect((await getDoc(doc.id)).captions).toEqual([])
  })

  it('validates language tags and file contents', async () => {
    const { doc } = await createDoc()
    const bad = (path: string, body: string) =>
      ctx.api('PUT', `/${SLUG}/${doc.id}/captions/${path}`, { as: 'editor', body, headers: { 'content-type': 'text/vtt' } })
    expect((await bad('not_a_lang!', VTT)).status).toBe(400)
    expect((await bad('en', 'just text')).status).toBe(400)
    expect((await bad('en', '')).status).toBe(400)
  })

  it('requires update access to change captions', async () => {
    const { doc } = await createDoc()
    const res = await ctx.api('PUT', `/${SLUG}/${doc.id}/captions/en`, {
      as: 'viewer',
      body: VTT,
      headers: { 'content-type': 'text/vtt' },
    })
    expect(res.status).toBe(403)
    expect((await ctx.api('POST', `/${SLUG}/${doc.id}/captions/en/generate`)).status).toBe(403)
  })

  it('returns 409 for documents without a video', async () => {
    const empty = await ctx.payload.create({ collection: SLUG, data: { title: 'x' }, overrideAccess: true })
    expect((await ctx.api('GET', `/${SLUG}/${empty.id}/captions`, { as: 'admin' })).status).toBe(409)
  })
})

describe('downloads', () => {
  it('creates an MP4 download, tracks it to ready and exposes it in playback', async () => {
    const { doc, video } = await createDoc()
    const res = await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'default' } })
    expect(res.status).toBe(201)
    expect(((await res.json()) as any).downloads.default.status).toBe('inprogress')
    expect((await getDoc(doc.id)).downloads).toMatchObject({ mp4: 'inprogress' })

    await waitFor(async () => {
      const body = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer' })).json()) as any
      return body.downloads.default?.status === 'ready'
    })
    expect((await getDoc(doc.id)).downloads).toMatchObject({ mp4: 'ready', mp4Percent: 100 })

    const playback = (await (await ctx.api('GET', `/${SLUG}/${doc.id}/playback`)).json()) as any
    expect(playback.urls.downloadMp4).toBe(`${ctx.fake.deliveryBaseUrl}/${video.uid}/downloads/default.mp4`)
    expect((await fetch(playback.urls.downloadMp4)).status).toBe(200)
  })

  it('creates and deletes audio downloads', async () => {
    const { doc, video } = await createDoc()
    expect((await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'audio' } })).status).toBe(201)
    expect(ctx.fake.videos.get(video.uid)!.downloads.audio).toBeDefined()
    const del = await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/audio`, { as: 'editor' })
    expect(del.status).toBe(200)
    expect(ctx.fake.videos.get(video.uid)!.downloads.audio).toBeUndefined()
    expect((await getDoc(doc.id)).downloads).toMatchObject({ audio: null })
  })

  it('validates type and access', async () => {
    const { doc } = await createDoc()
    expect((await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'editor', body: { type: 'gif' } })).status).toBe(400)
    expect((await ctx.api('DELETE', `/${SLUG}/${doc.id}/downloads/gif`, { as: 'editor' })).status).toBe(400)
    expect((await ctx.api('POST', `/${SLUG}/${doc.id}/downloads`, { as: 'viewer', body: {} })).status).toBe(403)
  })
})
