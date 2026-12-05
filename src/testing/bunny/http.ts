/** @description Bunny's response shapes and the context every route of the fake receives. */
import type { IncomingMessage, ServerResponse } from 'node:http'

import { sendJson } from '../shared/http.js'
import type { BunnyState } from './state.js'
import type { FakeVideo } from './types.js'

export const CORS = {
	'access-control-allow-headers': '*',
	'access-control-allow-methods': 'GET,POST,PATCH,HEAD,OPTIONS,PUT,DELETE',
	'access-control-allow-origin': '*',
	'access-control-expose-headers': 'Location, Upload-Offset, Upload-Length, Tus-Resumable',
}

/** @description Answers JSON, with CORS headers (Bunny sends them on every API response). */
export const json = (
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Record<string, string> = {},
): true => {
	sendJson(res, status, body, { ...CORS, ...headers })
	return true
}

export const statusModel = (
	statusCode: number,
	message: string,
): { message: string; statusCode: number; success: boolean } => ({
	message,
	statusCode,
	success: statusCode < 400,
})

/** @description Answers Bunny's `StatusModel`. */
export const sendStatus = (res: ServerResponse, statusCode: number, message: string): true =>
	json(res, statusCode, statusModel(statusCode, message))

/** @description Answers a plain response with CORS headers. */
export const sendPlain = (
	res: ServerResponse,
	status: number,
	body?: Buffer | string,
	headers: Record<string, string> = {},
): true => {
	res.writeHead(status, { ...CORS, ...headers })
	res.end(body)
	return true
}

export interface BunnyRoute {
	method: string
	req: IncomingMessage
	res: ServerResponse
	state: BunnyState
	url: URL
}

/**
 * @description A route handler: answers and resolves true, or resolves false to let the next one
 * try.
 */
export type BunnyHandler = (route: BunnyRoute) => Promise<boolean>

/** @description A Stream API request (`/library/:id/videos/…`) once authorized and read. */
export interface BunnyApiRoute extends BunnyRoute {
	body: Record<string, unknown>
	rawBody: Buffer
	/** @description Decoded path segments after `/library/:id/videos`. */
	segments: string[]
}

export type BunnyApiHandler = (route: BunnyApiRoute) => boolean

/** @description A route of one video (`/library/:id/videos/:guid/…`), given the video. */
export type VideoHandler = (route: BunnyApiRoute, video: FakeVideo) => boolean
