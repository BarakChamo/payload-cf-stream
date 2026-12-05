/**
 * @description HTTP plumbing every fake provider server shares: reading bodies, answering JSON,
 * serving the HLS fixture and running the server itself.
 */
import { generateKeyPairSync } from 'node:crypto'
import type { KeyPairKeyObjectResult } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'

import type { FakeRequestLog } from '../types.js'

/** @description A plain JSON object (not an array or `null`). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value)

export const readBody = async (req: IncomingMessage): Promise<Buffer> =>
	new Promise((resolve, reject) => {
		const chunks: Buffer[] = []
		req.on('data', (c: Buffer) => {
			chunks.push(c)
		})
		req.on('end', () => {
			resolve(Buffer.concat(chunks))
		})
		req.on('error', reject)
	})

/**
 * @description Parses a body as JSON (an empty body counts as `{}`). Invalid JSON throws, so the
 * server answers 500; JSON that isn't an object reads as `{}`.
 */
const parseJsonObject = (raw: Buffer): Record<string, unknown> => {
	const text = raw.toString('utf8')
	const parsed: unknown = JSON.parse(text === '' ? '{}' : text)
	return isRecord(parsed) ? parsed : {}
}

/** @description Reads a request body as a JSON object (see `parseJsonObject`). */
export const readJsonObject = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
	const raw = await readBody(req)
	return parseJsonObject(raw)
}

export const sendJson = (
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
): void => {
	res.writeHead(status, { 'content-type': 'application/json', ...headers })
	res.end(JSON.stringify(body))
}

/** @description Content type of a file of the HLS fixture. */
export const fixtureContentType = (file: string): string => {
	if (file.endsWith('.m3u8')) {
		return 'application/vnd.apple.mpegurl'
	}
	return file.endsWith('.m4s') ? 'video/iso.segment' : 'video/mp4'
}

/** @description The playlist served when no HLS fixture directory is configured. */
export const STUB_PLAYLIST = '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-ENDLIST\n'

/** @description The page every fake serves as its player. */
export const fakePlayerPage = (inner: string): string =>
	`<!doctype html><html><body style="margin:0;background:#111;color:#eee;font:14px sans-serif;display:grid;place-items:center;height:100vh">${inner}</body></html>`

/** @description The thumbnail image every fake serves (an SVG play button). */
export const placeholderSvg = (fill: string): string =>
	`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="${fill}"/><polygon points="65,30 65,60 95,45" fill="#fff"/></svg>`

/**
 * @description Delivering a webhook is best effort: a receiver that is down is not the fake's
 * problem.
 */
export const ignoreDeliveryFailure = (): void => {
	// Nothing to do: the fake doesn't retry.
}

/** @description The error message of something thrown. */
export const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error)

/** @description `url` without trailing slashes. */
export const trimTrailingSlashes = (url: string): string => url.replace(/\/+$/u, '')

/**
 * @description A configured public URL without trailing slashes, or `undefined` when unset or
 * empty.
 */
export const normalizePublicUrl = (url: string | undefined): string | undefined => {
	const trimmed = url === undefined ? '' : trimTrailingSlashes(url)
	return trimmed === '' ? undefined : trimmed
}

/**
 * @description A fresh RSA key pair, made synchronously because the public test helpers that need
 * one (`localSigningOptions`, `createSigningKey`) are synchronous.
 */
export const generateRsaKeyPair = (): KeyPairKeyObjectResult =>
	// oxlint-disable-next-line node/no-sync -- part of synchronous public helpers (FakeProviderServer.localSigningOptions); test-only code
	generateKeyPairSync('rsa', { modulusLength: 2048 })

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>
type ErrorHandler = (res: ServerResponse, error: unknown) => void

/**
 * @description The HTTP server and timers of a fake: listens on 127.0.0.1, and clears pending
 * timers when stopped.
 */
export class FakeServerHost {
	/** @description Base URL of the running server (empty until started). */
	public baseUrl = ''
	private readonly port: number
	private readonly publicUrl: string | undefined
	private httpServer: null | Server = null
	private readonly timers = new Set<NodeJS.Timeout>()

	public constructor(port: number, publicUrl: string | undefined) {
		this.port = port
		this.publicUrl = publicUrl
	}

	/** @description The HTTP server while running (null otherwise). */
	public get server(): null | Server {
		return this.httpServer
	}

	public async start(handler: Handler, onError: ErrorHandler): Promise<void> {
		const server = createServer((req, res) => {
			handler(req, res).catch((error: unknown) => {
				onError(res, error)
			})
		})
		this.httpServer = server
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject)
			server.listen(this.port, '127.0.0.1', () => {
				server.off('error', reject)
				resolve()
			})
		}).catch((error: unknown) => {
			this.httpServer = null
			throw error
		})
		const address = server.address()
		const port = typeof address === 'object' && address !== null ? address.port : this.port
		this.baseUrl = this.publicUrl ?? `http://127.0.0.1:${port}`
	}

	public async stop(): Promise<void> {
		for (const t of this.timers) {
			clearTimeout(t)
		}
		this.timers.clear()
		const server = this.httpServer
		if (server) {
			await new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
			})
			server.closeAllConnections()
			this.httpServer = null
		}
	}

	/** @description Runs `fn` after `delay` ms, unless the server is stopped first. */
	public schedule(fn: () => void, delay: number): void {
		const timer = setTimeout(() => {
			this.timers.delete(timer)
			fn()
		}, delay)
		this.timers.add(timer)
	}
}

/** @description The context a fake's route handlers receive. */
export interface RouteContext<State> {
	method: string
	req: IncomingMessage
	res: ServerResponse
	state: State
	url: URL
}

/**
 * @description Dispatches a request of a fake: logs it, answers CORS preflights, then tries each
 * route in order until one answers.
 */
export const dispatchRoutes = async <State extends { baseUrl: string; requests: FakeRequestLog[] }>(
	routes: readonly ((route: RouteContext<State>) => Promise<boolean>)[],
	cors: Record<string, string>,
	state: State,
	req: IncomingMessage,
	res: ServerResponse,
): Promise<void> => {
	const url = new URL(req.url ?? '/', state.baseUrl)
	const method = (req.method ?? 'GET').toUpperCase()
	state.requests.push({ method, path: `${url.pathname}${url.search}` })
	if (method === 'OPTIONS') {
		res.writeHead(204, { ...cors, 'tus-resumable': '1.0.0' })
		res.end()
		return
	}
	for (const handler of routes) {
		if (await handler({ method, req, res, state, url })) {
			return
		}
	}
}
