/**
 * Real webhook delivery: Cloudflare → public tunnel → Payload → plugin webhook endpoint.
 *
 * Opt-in (it replaces the account's single webhook for the duration of the test and restores it after):
 *   VIDEO_LIVE_WEBHOOK_TUNNEL=true npm run test:live -- test/live/webhook-delivery.test.ts
 * opens a temporary trycloudflare.com quick tunnel (needs `cloudflared` on PATH). To reuse a public URL
 * you already have (quick tunnels are rate limited), set VIDEO_LIVE_WEBHOOK_PUBLIC_URL and
 * VIDEO_LIVE_WEBHOOK_PORT instead, as for the Mux and Bunny delivery tests.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { StreamWebhook } from '../../src/providers/cloudflare/types.js'

import { StreamClient } from '../../src/providers/cloudflare/client.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'
import { servePayload, type ServedPayload, waitForStatus } from '../helpers/serve.js'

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
const PUBLIC_URL = process.env.VIDEO_LIVE_WEBHOOK_PUBLIC_URL?.replace(/\/+$/, '')
const PORT = Number(process.env.VIDEO_LIVE_WEBHOOK_PORT)
const existingUrl = Boolean(PUBLIC_URL && Number.isInteger(PORT) && PORT > 0)
const enabled = Boolean(accountId && apiToken && (existingUrl || (process.env.VIDEO_LIVE_WEBHOOK_TUNNEL === 'true' && hasCloudflared)))
const CREATOR = 'payload-video-streaming-test'
const SMALL = readFileSync(path.resolve(import.meta.dirname, '../fixtures/sample-2s.mp4'))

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
  let served: ServedPayload | undefined
  let publicUrl: string
  let tunnel: { proc: ChildProcess; url: string } | undefined
  let client: StreamClient
  let previous: null | StreamWebhook = null
  let registered = false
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

    served = await servePayload(ctx.payload.config, existingUrl ? PORT : 0)
    if (existingUrl) {
      publicUrl = PUBLIC_URL!
    } else {
      tunnel = await startTunnel(served.port)
      publicUrl = tunnel.url
    }
    // Wait until the public URL routes to us: an unsigned POST reaches the plugin and is refused.
    await waitForStatus(`${publicUrl}/api/${SLUG}/webhook/cloudflare`, [401])
    served.deliveries.length = 0

    previous = await client.getWebhook()
    const hook = await client.setWebhook(`${publicUrl}/api/${SLUG}/webhook/cloudflare`)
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
    await served?.close()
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

    const deliveries = served!.deliveries.filter((d) => d.path.endsWith('/webhook/cloudflare'))
    expect(deliveries.some((d) => d.body.includes(upload.uid) && d.status === 200)).toBe(true)
    expect(deliveries.every((d) => d.status === 200)).toBe(true)
    expect(doc).toMatchObject({ assetId: upload.uid, readyToStream: true, status: 'ready' })
    expect(doc!.duration).toBeGreaterThan(1)

    expect((await ctx.api('DELETE', `/${SLUG}/${upload.id}`, { as: 'admin' })).status).toBe(200)
    created.delete(upload.uid)
  })
})
