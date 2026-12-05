import { execFileSync, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, assert, beforeAll, describe, expect, it } from 'vitest'

import { StreamClient } from '../../src/providers/cloudflare/client.js'
import type { StreamWebhook } from '../../src/providers/cloudflare/types.js'
import { defined } from '../helpers/defined.js'
import { setupCloudflarePayload, SLUG } from '../helpers/payload.js'
import { servePayload, waitForStatus } from '../helpers/serve.js'
import type { ServedPayload } from '../helpers/serve.js'
/**
 * @description Real webhook delivery: Cloudflare → public tunnel → Payload → plugin webhook
 * endpoint.
 *
 * Opt-in (it replaces the account's single webhook for the duration of the test and restores it
 * after): VIDEO_LIVE_WEBHOOK_TUNNEL=true npm run test:live -- test/live/webhook-delivery.test.ts
 * opens a temporary trycloudflare.com quick tunnel (needs `cloudflared` on PATH). To reuse a public
 * URL you already have (quick tunnels are rate limited), set VIDEO_LIVE_WEBHOOK_PUBLIC_URL and
 * VIDEO_LIVE_WEBHOOK_PORT instead, as for the Mux and Bunny delivery tests.
 */
import { typed } from '../helpers/typed.js'
import { credentials, realProviderOptions } from './cloudflare.shared.js'
import { CREATOR, hasEnv, isSet, json, readFixture } from './live.shared.js'
import type { Fixture } from './live.shared.js'

const hasCloudflared = (() => {
	try {
		// oxlint-disable-next-line node/no-sync -- describe.skipIf needs the answer while vitest collects the file, before any hook could await it
		execFileSync('cloudflared', ['--version'], { stdio: 'ignore' })
		return true
	} catch {
		return false
	}
})()
const PUBLIC_URL = process.env.VIDEO_LIVE_WEBHOOK_PUBLIC_URL?.replace(/\/+$/u, '')
const PORT = Number(process.env.VIDEO_LIVE_WEBHOOK_PORT)
const existingUrl = isSet(PUBLIC_URL) && Number.isInteger(PORT) && PORT > 0
const enabled =
	hasEnv('CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_API_TOKEN') &&
	(existingUrl || (process.env.VIDEO_LIVE_WEBHOOK_TUNNEL === 'true' && hasCloudflared))

const startTunnelOnce = async (port: number): Promise<{ proc: ChildProcess; url: string }> =>
	new Promise((resolve, reject) => {
		const proc = spawn(
			'cloudflared',
			['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
			{
				stdio: ['ignore', 'pipe', 'pipe'],
			},
		)
		const timer = setTimeout(() => {
			proc.kill()
			reject(new Error('cloudflared did not report a tunnel URL within 60s'))
		}, 60_000)
		const onData = (chunk: Buffer) => {
			const match = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/u.exec(chunk.toString())
			if (match) {
				clearTimeout(timer)
				resolve({ proc, url: match[0] })
			}
		}
		proc.stdout.on('data', onData)
		proc.stderr.on('data', onData)
		proc.on('exit', (code) => {
			clearTimeout(timer)
			reject(new Error(`cloudflared exited early (code ${code})`))
		})
	})

/** @description Quick-tunnel provisioning is rate limited (429) – retry with backoff. */
const startTunnel = async (
	port: number,
	attempts = 5,
): Promise<{ proc: ChildProcess; url: string }> => {
	for (let i = 1; ; i += 1) {
		try {
			return await startTunnelOnce(port)
		} catch (error) {
			if (i >= attempts) {
				throw error
			}
			await sleep(15_000 * i)
		}
	}
}

describe.skipIf(!enabled)('live webhook delivery (Cloudflare → tunnel → Payload)', () => {
	let ctx: Awaited<ReturnType<typeof setupCloudflarePayload>> | undefined
	let served: ServedPayload | undefined
	let publicUrl: string
	let tunnel: { proc: ChildProcess; url: string } | undefined
	let client: StreamClient
	let previous: null | StreamWebhook = null
	let registered: boolean | undefined
	const created = new Set<string>()
	let small: Fixture

	beforeAll(async () => {
		small = await readFixture('sample-2s.mp4')
		client = new StreamClient(credentials())
		ctx = await setupCloudflarePayload({
			pluginOptions: { upload: { creator: () => CREATOR } },
			providerOptions: {
				...realProviderOptions(),
				// Real secret is set once Cloudflare issues it (below).
				webhook: { secret: 'placeholder' },
			},
		})

		served = await servePayload(ctx.payload.config, existingUrl ? PORT : 0)
		if (existingUrl) {
			publicUrl = defined(PUBLIC_URL, 'VIDEO_LIVE_WEBHOOK_PUBLIC_URL')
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
		assert.isTrue(isSet(hook.secret), 'Cloudflare issues a webhook secret')
		ctx.provider.options.webhook.secret = defined(hook.secret, 'webhook secret')
	})

	afterAll(async () => {
		if (registered === true) {
			const restore = previous?.notificationUrl
			await (isSet(restore) ? client.setWebhook(restore) : client.deleteWebhook()).catch(() => {})
		}
		for (const uid of created) {
			await client.deleteVideo(uid).catch(() => {})
		}
		tunnel?.proc.kill()
		await served?.close()
		await ctx?.cleanup()
	})

	it('a signed Cloudflare webhook marks the document ready without any sync call', async () => {
		const { api, payload } = defined(ctx, 'Payload test context')
		const res = await api('POST', `/${SLUG}/upload`, {
			as: 'editor',
			body: {
				filename: 'webhook.mp4',
				size: small.length,
				title: 'payload-video-streaming live: webhook',
			},
		})
		expect(res.status).toBe(201)
		const result = await json<{
			assetId: string
			id: number | string
			upload: { url: string }
		}>(res)
		const upload = { id: result.id, uid: result.assetId }
		created.add(upload.uid)

		const form = new FormData()
		form.append('file', new Blob([small], { type: 'video/mp4' }), 'webhook.mp4')
		const sent = await fetch(result.upload.url, { body: form, method: 'POST' })
		expect(sent.status).toBe(200)

		// Only the webhook can move the document to ready: nothing here calls /sync or the Stream API.
		const deadline = Date.now() + 300_000
		let doc: Record<string, unknown> | undefined
		while (Date.now() < deadline) {
			doc = typed<Record<string, unknown>>(
				await payload.findByID({ collection: SLUG, id: upload.id, overrideAccess: true }),
			)
			if (doc.readyToStream === true) {
				break
			}
			await sleep(3000)
		}

		const deliveries = defined(served, 'served Payload').deliveries.filter((d) =>
			d.path.endsWith('/webhook/cloudflare'),
		)
		expect(deliveries.some((d) => d.body.includes(upload.uid) && d.status === 200)).toBe(true)
		expect(deliveries.every((d) => d.status === 200)).toBe(true)
		expect(doc).toMatchObject({ assetId: upload.uid, readyToStream: true, status: 'ready' })
		expect(doc?.duration).toBeGreaterThan(1)

		const deleted = await api('DELETE', `/${SLUG}/${upload.id}`, { as: 'admin' })
		expect(deleted.status).toBe(200)
		created.delete(upload.uid)
	})
})
