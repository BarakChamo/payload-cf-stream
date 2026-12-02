/** Bunny uploads (tus signed on the server, import, replace) and webhooks (re-fetch, EventId, age). */
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { BUNNY_WEBHOOK_STATUS } from '../../../src/providers/bunny/types.js'
import { getDoc, setupBunnyPayload, SLUG, waitFor } from '../../helpers/payload.js'

const SECRET = 'bunny-read-only-key'
let ctx: Awaited<ReturnType<typeof setupBunnyPayload>>

beforeAll(async () => {
  ctx = await setupBunnyPayload({ providerOptions: (fake) => fake.webhookOptions(SECRET) })
})
afterAll(async () => {
  await ctx?.cleanup()
})

const uploadJson = async (body: object) => {
  const res = await ctx.api('POST', `/${SLUG}/upload`, { as: 'editor', body })
  return { body: (await res.json()) as Record<string, any>, res }
}

const tusUpload = (upload: Record<string, any>, file: Buffer) =>
  new Promise<void>((resolve, reject) => {
    new tus.Upload(file, {
      endpoint: upload.endpoint,
      headers: upload.headers,
      metadata: { filename: 'clip.mp4', filetype: 'video/mp4', ...upload.metadata },
      onError: reject,
      onSuccess: () => resolve(),
      retryDelays: [],
    }).start()
  })

const postWebhook = (body: string, headers: Record<string, string>) => ctx.api('POST', `/${SLUG}/webhook/bunny`, { body, headers })

describe('Bunny uploads', () => {
  it('creates the video, then the browser uploads straight to Bunny with signed tus headers', async () => {
    const { body, res } = await uploadJson({ filename: 'Holiday clip.mp4', size: 2048, title: 'Holiday' })
    expect(res.status).toBe(201)
    const guid = body.assetId as string
    expect(body.upload).toMatchObject({
      endpoint: `${ctx.fake.url}/tusupload`,
      headers: { LibraryId: ctx.fake.libraryId, VideoId: guid },
      metadata: { title: 'Holiday' },
      protocol: 'tus',
      ref: { assetId: guid },
    })
    expect(body.upload.headers.AuthorizationSignature).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(body)).not.toContain(ctx.fake.apiKey)
    expect(await getDoc(ctx, body.id)).toMatchObject({ assetId: guid, provider: 'bunny', status: 'waiting' })

    await tusUpload(body.upload, Buffer.alloc(2048, 1))
    expect(ctx.fake.videos.get(guid)!.storageSize).toBe(2048)
    const doc = await waitFor(async () => {
      const d = ((await (await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })).json()) as any).doc
      return d.status === 'ready' ? d : null
    })
    expect(doc).toMatchObject({ duration: 5, height: 720, progress: 100, readyToStream: true, title: 'Holiday', width: 1280 })
  })

  it('reports encoding progress while transcoding', async () => {
    const { body } = await uploadJson({ size: 10 })
    ctx.fake.simulateUpload({ assetId: body.assetId })
    ctx.fake.setStatus(body.assetId, 'processing')
    const doc = ((await (await ctx.api('POST', `/${SLUG}/${body.id}/sync`, { as: 'editor' })).json()) as any).doc
    expect(doc).toMatchObject({ progress: 50, status: 'processing' })
  })

  it('imports by URL: Bunny fetches the file, the plugin finds the new video and names it', async () => {
    const res = await ctx.api('POST', `/${SLUG}/import`, { as: 'editor', body: { title: 'Trailer', url: 'https://example.com/t.mp4' } })
    expect(res.status).toBe(201)
    const { doc } = (await res.json()) as { doc: Record<string, any> }
    expect(ctx.fake.videos.get(doc.assetId)!.title).toBe('Trailer')
    expect([...ctx.fake.videos.values()].some((v) => v.title.startsWith('pvs-import-'))).toBe(false)
    expect(ctx.fake.requests.some((r) => r.method === 'POST' && r.path.endsWith('/videos/fetch'))).toBe(true)
  })

  it('replaces a video with a new one and deletes the old one once the new one is ready', async () => {
    const first = await uploadJson({ size: 10, title: 'Replace me' })
    ctx.fake.simulateUpload({ assetId: first.body.assetId })
    ctx.fake.setStatus(first.body.assetId, 'ready')
    await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })

    const second = await uploadJson({ id: first.body.id, size: 10 })
    expect(second.body.assetId).not.toBe(first.body.assetId)
    // The original keeps playing until the replacement is ready.
    expect(await getDoc(ctx, first.body.id)).toMatchObject({ assetId: second.body.assetId, replacedAssetId: first.body.assetId })
    expect(ctx.fake.hasAsset(first.body.assetId)).toBe(true)

    ctx.fake.simulateUpload({ assetId: second.body.assetId })
    ctx.fake.setStatus(second.body.assetId, 'ready')
    await ctx.api('POST', `/${SLUG}/${first.body.id}/sync`, { as: 'editor' })
    expect(await getDoc(ctx, first.body.id)).toMatchObject({ assetId: second.body.assetId, replacedAssetId: null, status: 'ready' })
    expect(ctx.fake.hasAsset(first.body.assetId)).toBe(false)
  })
})

describe('Bunny webhooks', () => {
  const pending = async () => {
    const { body } = await uploadJson({ size: 10 })
    ctx.fake.simulateUpload({ assetId: body.assetId })
    return body as { assetId: string; id: number | string }
  }

  it('re-fetches the video, so the state comes from the API, not the event', async () => {
    const { assetId, id } = await pending()
    ctx.fake.setStatus(assetId, 'ready')
    // An older "Queued" event arriving late still leaves the document ready.
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET, { Status: BUNNY_WEBHOOK_STATUS.Queued })
    const res = await postWebhook(body, headers)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ matched: true, ok: true })
    expect(await getDoc(ctx, id)).toMatchObject({ readyToStream: true, status: 'ready' })

    const late = ctx.fake.buildWebhook(assetId, SECRET, { Status: BUNNY_WEBHOOK_STATUS.Encoding })
    expect((await postWebhook(late.body, late.headers)).status).toBe(200)
    expect((await getDoc(ctx, id)).status).toBe('ready')
  })

  it('drops duplicate deliveries by EventId', async () => {
    const { assetId } = await pending()
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET, { EventId: 'evt-dup-1' })
    expect((await postWebhook(body, headers)).status).toBe(200)
    const before = ctx.fake.requests.length
    expect(await (await postWebhook(body, headers)).json()).toEqual({ matched: false, ok: true })
    expect(ctx.fake.requests.length).toBe(before)
  })

  it('rejects stale and tampered notifications', async () => {
    const { assetId } = await pending()
    const old = ctx.fake.buildWebhook(assetId, SECRET, { Timestamp: new Date(Date.now() - 7 * 3600_000).toISOString().replace('Z', '') })
    expect((await postWebhook(old.body, old.headers)).status).toBe(400)
    const { body, headers } = ctx.fake.buildWebhook(assetId, SECRET)
    expect((await postWebhook(body.replace(assetId, 'someone-else'), headers)).status).toBe(401)
    expect((await postWebhook(body, ctx.fake.buildWebhook(assetId, 'not-the-read-only-key').headers)).status).toBe(401)
  })

  it('accepts the notifications the fake library sends as videos are processed', async () => {
    const received: { body: string; headers: Record<string, string> }[] = []
    const { createServer } = await import('node:http')
    const server = createServer((req, res) => {
      let raw = ''
      req.on('data', (c: Buffer) => (raw += c.toString()))
      req.on('end', () => {
        const headers = Object.entries(req.headers).filter(([k]) => k.startsWith('x-bunnystream') || k === 'content-type')
        received.push({ body: raw, headers: Object.fromEntries(headers) as Record<string, string> })
        res.end()
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    ctx.fake.library.webhookUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`
    try {
      const { body } = await uploadJson({ size: 10 })
      ctx.fake.simulateUpload({ assetId: body.assetId })
      const mine = () => received.filter((r) => JSON.parse(r.body).VideoGuid === body.assetId)
      await waitFor(() => mine().some((r) => JSON.parse(r.body).Status === BUNNY_WEBHOOK_STATUS.Finished))
      for (const hook of mine()) {
        const res = await postWebhook(hook.body, hook.headers)
        expect(res.status).toBe(200)
      }
      expect(mine().map((r) => JSON.parse(r.body).Status)).toEqual([BUNNY_WEBHOOK_STATUS.Queued, BUNNY_WEBHOOK_STATUS.Encoding, BUNNY_WEBHOOK_STATUS.Finished])
      expect(await getDoc(ctx, body.id)).toMatchObject({ status: 'ready' })
    } finally {
      ctx.fake.library.webhookUrl = null
      server.close()
    }
  })
})
