/**
 * Real webhook delivery: Cloudflare → public tunnel → Payload → plugin webhook endpoint.
 *
 * Opt-in (it replaces the account's single webhook for the duration of the test and restores it after):
 *   VIDEO_LIVE_WEBHOOK_TUNNEL=true npm run test:live -- test/live/webhook-delivery.test.ts
 * Requires `cloudflared` on PATH (a temporary trycloudflare.com quick tunnel is opened and closed).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { StreamWebhook } from '../../src/providers/cloudflare/types.js'

import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const apiToken = process.env.CLOUDFLARE_STREAM_API_TOKEN
const hasCloudflared = (() => {
  try {
    execFileSync('cloudflared', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const enabled = Boolean(accountId && apiToken && process.env.VIDEO_LIVE_WEBHOOK_TUNNEL === 'true' && hasCloudflared)
const CREATOR = 'payload-video-streaming-test'
const SMALL = readFileSync(path.resolve(import.meta.dirname, '../fixtures/sample-2s.mp4'))

type Delivery = { status: number; uid?: string }

/** Quick-tunnel provisioning is rate limited (429) – retry with backoff. */
const startTunnel = async (port: number, attempts = 5): Promise<{ proc: ChildProcess; url: string }> => {
  for (let i = 1; ; i++) {
    try {
      return await startTunnelOnce(port)
    } catch (error) {
      if (i >= attempts) {
        throw error
      }
      await new Promise((r) => setTimeout(r, 15_000 * i))
    }
  }
}

const startTunnelOnce = (port: number): Promise<{ proc: ChildProcess; url: string }> =>
  new Promise((resolve, reject) => {
    const proc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const timer = setTimeout(() => {
      proc.kill()
      reject(new Error('cloudflared did not report a tunnel URL within 60s'))
    }, 60_000)
    const onData = (chunk: Buffer) => {
      const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(chunk.toString())
      if (match) {
        clearTimeout(timer)
        resolve({ proc, url: match[0] })
      }
    }
    proc.stdout!.on('data', onData)
    proc.stderr!.on('data', onData)
    proc.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`cloudflared exited early (code ${code})`))
    })
  })

describe.skipIf(!enabled)('live webhook delivery (Cloudflare → tunnel → Payload)', () => {
  let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>>
  let server: Server
  let tunnel: { proc: ChildProcess; url: string } | undefined
  let client: StreamClient
  let previous: null | StreamWebhook = null
  let registered = false
  const deliveries: Delivery[] = []
  const created = new Set<string>()

  beforeAll(async () => {
    client = new StreamClient({ accountId: accountId!, apiToken: apiToken! })
    ctx = await setupCloudflarePayload({
      pluginOptions: { upload: { creator: () => CREATOR } },
      providerOptions: {
        accountId: accountId!,
        apiBaseUrl: undefined,
        apiToken: apiToken!,
        deliveryBaseUrl: undefined,
        upload: { maxDurationSeconds: 60 },
        // Real secret is set once Cloudflare issues it (below).
        webhook: { secret: 'placeholder' },
      },
    })

    // Plain Node server → Payload's REST pipeline.
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) {
        chunks.push(chunk as Buffer)
      }
      const body = Buffer.concat(chunks)
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
          headers.set(key, value)
        }
      }
      const request = new Request(`http://localhost:3000${req.url}`, {
        body: ['GET', 'HEAD'].includes(req.method!) ? undefined : body,
        headers,
        method: req.method,
      })
      const response = await handleEndpoints({ config: ctx.payload.config, request })
      if (req.url?.endsWith('/webhook/cloudflare')) {
        let uid: string | undefined
        try {
          uid = (JSON.parse(body.toString()) as { uid?: string }).uid
        } catch {
          /* ignore */
        }
        deliveries.push({ status: response.status, uid })
      }
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port

    tunnel = await startTunnel(port)
    // Wait until the quick tunnel's hostname resolves and routes to us.
    const deadline = Date.now() + 90_000
    for (;;) {
      const status = await fetch(`${tunnel.url}/api/${SLUG}/webhook/cloudflare`, { method: 'POST' })
        .then((r) => r.status)
        .catch(() => 0)
      if (status === 401) {
        break // our endpoint answered (no signature)
      }
      if (Date.now() > deadline) {
        throw new Error(`tunnel never became reachable (last status ${status})`)
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    deliveries.length = 0

    previous = await client.getWebhook()
    const hook = await client.setWebhook(`${tunnel.url}/api/${SLUG}/webhook/cloudflare`)
    registered = true
    expect(hook.secret).toBeTruthy()
    ctx.provider.options.webhook.secret = hook.secret!
  })

  afterAll(async () => {
    if (registered) {
      if (previous?.notificationUrl) {
        await client.setWebhook(previous.notificationUrl).catch(() => undefined)
      } else {
        await client.deleteWebhook().catch(() => undefined)
      }
    }
    for (const uid of created) {
      await client.deleteVideo(uid).catch(() => undefined)
    }
    tunnel?.proc.kill()
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    await ctx?.cleanup()
  })

  it('a signed Cloudflare webhook marks the document ready without any sync call', async () => {
    const res = await ctx.api('POST', `/${SLUG}/upload`, {
      as: 'editor',
      body: { filename: 'webhook.mp4', size: SMALL.length, title: 'payload-video-streaming live: webhook' },
    })
    expect(res.status).toBe(201)
    const result = (await res.json()) as { assetId: string; id: number | string; upload: { url: string } }
    const upload = { id: result.id, uid: result.assetId }
    created.add(upload.uid)

    const form = new FormData()
    form.append('file', new Blob([SMALL], { type: 'video/mp4' }), 'webhook.mp4')
    expect((await fetch(result.upload.url, { body: form, method: 'POST' })).status).toBe(200)

    // Only the webhook can move the document to ready: nothing here calls /sync or the Stream API.
    const deadline = Date.now() + 300_000
    let doc: Record<string, unknown> | undefined
    while (Date.now() < deadline) {
      doc = (await ctx.payload.findByID({
        collection: SLUG,
        id: upload.id,
        overrideAccess: true,
      })) as unknown as Record<string, unknown>
      if (doc.readyToStream) {
        break
      }
      await new Promise((r) => setTimeout(r, 3000))
    }

    expect(deliveries.some((d) => d.uid === upload.uid && d.status === 200)).toBe(true)
    expect(deliveries.every((d) => d.status === 200)).toBe(true)
    expect(doc).toMatchObject({ assetId: upload.uid, readyToStream: true, status: 'ready' })
    expect(doc!.duration).toBeGreaterThan(1)

    expect((await ctx.api('DELETE', `/${SLUG}/${upload.id}`, { as: 'admin' })).status).toBe(200)
    created.delete(upload.uid)
  })
})
