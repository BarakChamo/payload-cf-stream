/**
 * @description A local server standing in for a webhook endpoint the Bunny fake's library posts
 * its notifications to, and a reader for those notifications.
 */
import { createServer } from 'node:http'
import type { Server } from 'node:http'

export interface Hook {
	body: string
	headers: Record<string, string>
}

interface BunnyNotification {
	Status: number
	VideoGuid: string
}

const isNotification = (value: unknown): value is BunnyNotification =>
	typeof value === 'object' &&
	value !== null &&
	'Status' in value &&
	typeof value.Status === 'number' &&
	'VideoGuid' in value &&
	typeof value.VideoGuid === 'string'

export const notificationOf = (hook: Hook): BunnyNotification => {
	const parsed: unknown = JSON.parse(hook.body)
	if (!isNotification(parsed)) {
		throw new TypeError(`Not a Bunny notification: ${hook.body}`)
	}
	return parsed
}

/** @description A local server recording the notifications posted to it (Bunny's headers only). */
export const startHookReceiver = async (): Promise<{
	received: Hook[]
	server: Server
	url: string
}> => {
	const received: Hook[] = []
	const server = createServer((req, res) => {
		let raw = ''
		req.on('data', (c: Buffer) => {
			raw += c.toString()
		})
		req.on('end', () => {
			const headers: Record<string, string> = {}
			for (const [key, value] of Object.entries(req.headers)) {
				if (
					typeof value === 'string' &&
					(key.startsWith('x-bunnystream') || key === 'content-type')
				) {
					headers[key] = value
				}
			}
			received.push({ body: raw, headers })
			res.end()
		})
	})
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	const address = server.address()
	if (address === null || typeof address === 'string') {
		throw new Error('The hook receiver has no port')
	}
	return { received, server, url: `http://127.0.0.1:${address.port}/hook` }
}
