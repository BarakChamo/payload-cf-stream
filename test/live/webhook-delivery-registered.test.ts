/**
 * Real webhook delivery for providers whose webhook URL is registered by hand (Mux, Bunny Stream):
 * provider → public URL → Payload served on a local port → plugin webhook endpoint. The documents
 * reach `ready` through webhooks alone; nothing here calls sync or polls the provider.
 *
 * Opt-in. Expose a local port publicly (e.g. `cloudflared tunnel --url http://127.0.0.1:<port>`),
 * register `<public URL>/api/videos/webhook/mux` (Mux dashboard → Settings → Webhooks) and/or
 * `<public URL>/api/videos/webhook/bunny` (Bunny library → Webhooks), then:
 *
 *   VIDEO_LIVE_WEBHOOK_PUBLIC_URL=https://… VIDEO_LIVE_WEBHOOK_PORT=<port> \
 *     npm run test:live -- test/live/webhook-delivery-registered.test.ts
 *
 * Mux also needs MUX_WEBHOOK_SECRET (the webhook's signing secret); Bunny signs with the library's
 * Read-Only API key (BUNNY_STREAM_WEBHOOK_SECRET). Each provider is skipped without its credentials.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import * as tus from 'tus-js-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { DirectUpload } from '../../src/core/provider.js'

import { ChunkedUpload } from '../../src/components/chunkedUpload.js'
import { BunnyStreamClient } from '../../src/providers/bunny/client.js'
import { bunnyOptionsFromEnv } from '../../src/providers/bunny/env.js'
import { MuxClient } from '../../src/providers/mux/client.js'
import { type Delivery, servePayload, type ServedPayload, waitForStatus } from '../helpers/serve.js'
import { setupBunnyPayload, setupMuxPayload, SLUG, type TestContext } from '../helpers/payload.js'

const PUBLIC_URL = process.env.VIDEO_LIVE_WEBHOOK_PUBLIC_URL?.replace(/\/+$/, '')
const PORT = Number(process.env.VIDEO_LIVE_WEBHOOK_PORT)
const served = Boolean(PUBLIC_URL && Number.isInteger(PORT) && PORT > 0)
const CREATOR = 'payload-video-streaming-test'
const fixtures = path.resolve(import.meta.dirname, '../fixtures')
const SMALL = readFileSync(path.join(fixtures, 'sample-2s.mp4'))
const LARGE = readFileSync(path.join(fixtures, 'sample-4s-large.mp4'))

const mux = { secret: process.env.MUX_WEBHOOK_SECRET, tokenId: process.env.MUX_TOKEN_ID, tokenSecret: process.env.MUX_TOKEN_SECRET }
const bunny = bunnyOptionsFromEnv()
const bunnySecret = process.env.BUNNY_STREAM_WEBHOOK_SECRET

type UploadResult = { assetId?: string; id: number | string; upload: DirectUpload }

/** Waits for the document to turn ready. Only webhooks can do that here. */
const waitForWebhookReady = async (ctx: TestContext, id: number | string, timeoutMs = 480_000) => {
  const deadline = Date.now() + timeoutMs
  let doc: Record<string, unknown> | undefined
  while (Date.now() < deadline) {
    doc = (await ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true })) as unknown as Record<string, unknown>
    if (doc.readyToStream || doc.status === 'error') {
      break
    }
    await new Promise((r) => setTimeout(r, 3000))
  }
  return doc!
}

/** Runs one provider's delivery test on the shared port, one provider at a time. */
const deliverySuite = (
  name: string,
  providerId: 'bunny' | 'mux',
  enabled: boolean,
  setup: () => Promise<TestContext>,
  send: (upload: DirectUpload) => Promise<void>,
  cleanup: (doc: Record<string, unknown>) => Promise<void>,
) =>
  describe.skipIf(!served || !enabled)(`live webhook delivery (${name} → public URL → Payload)`, () => {
    let ctx: TestContext
    let server: ServedPayload
    let doc: Record<string, unknown> | undefined

    beforeAll(async () => {
      ctx = await setup()
      server = await servePayload(ctx.payload.config, PORT)
      // An unsigned POST through the public URL reaching the plugin proves the route works end to end.
      await waitForStatus(`${PUBLIC_URL}/api/${SLUG}/webhook/${providerId}`, [400, 401])
      server.deliveries.length = 0
    }, 120_000)

    afterAll(async () => {
      if (doc) {
        await cleanup(doc).catch(() => undefined)
      }
      await server?.close()
      await ctx?.cleanup()
    })

    it(`a signed ${name} webhook marks the document ready without any sync call`, async () => {
      const res = await ctx.api('POST', `/${SLUG}/upload`, {
        as: 'editor',
        body: { filename: 'webhook.mp4', size: (providerId === 'mux' ? LARGE : SMALL).length, title: `payload-video-streaming live: ${name} webhook` },
      })
      expect(res.status).toBe(201)
      const result = (await res.json()) as UploadResult
      doc = { id: result.id, ...result.upload.ref }
      await send(result.upload)

      doc = await waitForWebhookReady(ctx, result.id)
      expect(doc).toMatchObject({ provider: providerId, readyToStream: true, status: 'ready' })
      expect(doc.duration).toBeGreaterThan(1)

      const ours = server.deliveries.filter((d: Delivery) => d.path.endsWith(`/webhook/${providerId}`))
      expect(ours.length).toBeGreaterThan(0)
      expect(ours.some((d) => d.body.includes(String(doc!.assetId)))).toBe(true)
      expect(ours.every((d) => d.status === 200), JSON.stringify(ours.map((d) => d.status))).toBe(true)
    }, 600_000)
  })

deliverySuite(
  'Mux',
  'mux',
  Boolean(mux.secret && mux.tokenId && mux.tokenSecret),
  () =>
    setupMuxPayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: {
        apiBaseUrl: undefined,
        delivery: undefined,
        tokenId: mux.tokenId!,
        tokenSecret: mux.tokenSecret!,
        upload: { test: true },
        webhook: { secret: mux.secret! },
      },
    }) as unknown as Promise<TestContext>,
  async (upload) => {
    if (upload.protocol !== 'put-chunked') {
      throw new Error(`expected put-chunked, got ${upload.protocol}`)
    }
    await new ChunkedUpload({ chunkSize: 256 * 1024, file: new Blob([LARGE]), url: upload.url }).start()
  },
  async (doc) => {
    const client = new MuxClient({ tokenId: mux.tokenId!, tokenSecret: mux.tokenSecret! })
    if (doc.assetId) {
      await client.deleteAsset(String(doc.assetId))
    } else if (doc.uploadId) {
      await client.cancelUpload(String(doc.uploadId))
    }
  },
)

deliverySuite(
  'Bunny Stream',
  'bunny',
  Boolean(bunny?.libraryId && bunny.apiKey && bunny.cdnHostname && bunnySecret),
  () =>
    setupBunnyPayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: {
        apiBaseUrl: undefined,
        apiKey: bunny!.apiKey,
        cdnHostname: bunny!.cdnHostname,
        embedBaseUrl: undefined,
        libraryId: bunny!.libraryId,
        webhookSecret: bunnySecret!,
      },
    }) as unknown as Promise<TestContext>,
  async (upload) => {
    if (upload.protocol !== 'tus') {
      throw new Error(`expected tus, got ${upload.protocol}`)
    }
    await new Promise<void>((resolve, reject) => {
      new tus.Upload(SMALL, {
        endpoint: upload.endpoint,
        headers: upload.headers,
        metadata: { filetype: 'video/mp4', ...upload.metadata },
        onError: reject,
        onSuccess: () => resolve(),
        retryDelays: [0, 1000, 3000],
      }).start()
    })
  },
  async (doc) => {
    if (doc.assetId) {
      await new BunnyStreamClient({ apiKey: bunny!.apiKey, libraryId: String(bunny!.libraryId) }).deleteVideo(String(doc.assetId))
    }
  },
)
