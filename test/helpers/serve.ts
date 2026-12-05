/**
 * @description Serves a test Payload instance's REST API over plain Node HTTP, so real providers can reach it
 * through a public tunnel. Records every webhook delivery the plugin answers.
 */
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { handleEndpoints } from 'payload'
import type { SanitizedConfig } from 'payload'

export interface Delivery {
	body: string
	path: string
	status: number
}

export interface ServedPayload {
	close(): Promise<void>
	/** @description Webhook deliveries (`/webhook/<provider>`) in arrival order. */
	deliveries: Delivery[]
	port: number
}

/**
 * @description Listens on `port` (0 picks a free one) on 127.0.0.1 and passes every request to
 * Payload's endpoints.
 */
export const servePayload = async (config: SanitizedConfig, port = 0): Promise<ServedPayload> => {
	const deliveries: Delivery[] = []
	const server: Server = createServer(async (req, res) => {
		try {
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
			const response = await handleEndpoints({ config, request })
			if (/\/webhook\/[^/?]+/.test(req.url ?? '')) {
				deliveries.push({ body: body.toString(), path: req.url!, status: response.status })
			}
			res.writeHead(response.status, Object.fromEntries(response.headers))
			res.end(Buffer.from(await response.arrayBuffer()))
		} catch (error) {
			res.writeHead(500).end(String(error))
		}
	})
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(port, '127.0.0.1', resolve)
	})
	return {
		close: async () =>
			new Promise<void>((r) =>
				server.close(() => {
					r()
				}),
			),
		deliveries,
		port: (server.address() as AddressInfo).port,
	}
}

/** @description Waits until `url` answers with one of `statuses` (e.g. a tunnel becoming reachable). */
export const waitForStatus = async (
	url: string,
	statuses: number[],
	timeoutMs = 90_000,
): Promise<void> => {
	const deadline = Date.now() + timeoutMs
	let last = 0
	for (;;) {
		last = await fetch(url, { method: 'POST' })
			.then((r) => r.status)
			.catch(() => 0)
		if (statuses.includes(last)) {
			return
		}
		if (Date.now() > deadline) {
			throw new Error(`${url} never answered ${statuses.join('/')} (last status ${last})`)
		}
		await new Promise((r) => setTimeout(r, 2000))
	}
}
