/**
 * @description Serves a test Payload instance's REST API over plain Node HTTP, so real providers can reach it
 * through a public tunnel. Records every webhook delivery the plugin answers.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

import { handleEndpoints } from 'payload'
import type { SanitizedConfig } from 'payload'

export interface Delivery {
	body: string
	path: string
	status: number
}

export interface ServedPayload {
	close: () => Promise<void>
	/** @description Webhook deliveries (`/webhook/<provider>`) in arrival order. */
	deliveries: Delivery[]
	port: number
}

const WEBHOOK_PATH = /\/webhook\/[^/?]+/u

const readBody = async (req: IncomingMessage): Promise<Buffer<ArrayBuffer>> => {
	const chunks: Buffer[] = []
	for await (const chunk of req) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
	}
	return Buffer.concat(chunks)
}

const toHeaders = (req: IncomingMessage): Headers => {
	const headers = new Headers()
	for (const [key, value] of Object.entries(req.headers)) {
		if (typeof value === 'string') {
			headers.set(key, value)
		}
	}
	return headers
}

/**
 * @description Listens on `port` (0 picks a free one) on 127.0.0.1 and passes every request to
 * Payload's endpoints.
 */
export const servePayload = async (config: SanitizedConfig, port = 0): Promise<ServedPayload> => {
	const deliveries: Delivery[] = []
	const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		try {
			const body = await readBody(req)
			const method = req.method ?? 'GET'
			const url = req.url ?? ''
			const request = new Request(`http://localhost:3000${url}`, {
				body: ['GET', 'HEAD'].includes(method) ? undefined : body,
				headers: toHeaders(req),
				method,
			})
			const response = await handleEndpoints({ config, request })
			if (WEBHOOK_PATH.test(url)) {
				deliveries.push({ body: body.toString(), path: url, status: response.status })
			}
			res.writeHead(response.status, Object.fromEntries(response.headers))
			res.end(Buffer.from(await response.arrayBuffer()))
		} catch (error) {
			res.writeHead(500).end(String(error))
		}
	}
	const server: Server = createServer((req, res) => {
		void handle(req, res)
	})
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject)
		server.listen(port, '127.0.0.1', resolve)
	})
	const address = server.address()
	if (address === null || typeof address === 'string') {
		throw new Error(`Unexpected server address: ${String(address)}`)
	}
	return {
		close: async () =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
			}),
		deliveries,
		port: address.port,
	}
}

/** @description Waits until `url` answers with one of `statuses` (e.g. a tunnel becoming reachable). */
export const waitForStatus = async (
	url: string,
	statuses: number[],
	timeoutMs = 90_000,
): Promise<void> => {
	const deadline = Date.now() + timeoutMs
	for (;;) {
		const last = await fetch(url, { method: 'POST' })
			.then((r) => r.status)
			.catch(() => 0)
		if (statuses.includes(last)) {
			return
		}
		if (Date.now() > deadline) {
			throw new Error(`${url} never answered ${statuses.join('/')} (last status ${last})`)
		}
		await sleep(2000)
	}
}
