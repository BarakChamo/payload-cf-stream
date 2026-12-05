/** @description Cloudflare's response shapes and the context every route of the fake receives. */
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { CloudflareState } from './state.js'
import type { FakeVideo } from './types.js'

export const CORS = {
	'access-control-allow-headers': '*',
	'access-control-allow-methods': 'GET,POST,PATCH,HEAD,OPTIONS,PUT,DELETE',
	'access-control-allow-origin': '*',
	'access-control-expose-headers':
		'Location, Upload-Offset, Upload-Length, Tus-Resumable, stream-media-id',
}

export const envelope = (
	result: unknown,
	extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
	errors: [],
	messages: [],
	result,
	success: true,
	...extra,
})

export const failure = (code: number, message: string): Record<string, unknown> => ({
	errors: [{ code, message }],
	messages: [],
	result: null,
	success: false,
})

export const NOT_FOUND = 10_003
export const BAD_REQUEST = 10_005

export interface CloudflareRoute {
	method: string
	req: IncomingMessage
	res: ServerResponse
	state: CloudflareState
	url: URL
}

/**
 * @description A route handler: answers and resolves true, or resolves false to let the next one
 * try.
 */
export type CloudflareHandler = (route: CloudflareRoute) => Promise<boolean>

/** @description An API request (`/client/v4/accounts/:id/stream/…`) once authorized and read. */
export interface CloudflareApiRoute extends CloudflareRoute {
	body: Record<string, unknown>
	contentType: string
	rawBody: Buffer
	segments: string[]
}

export type CloudflareApiHandler = (route: CloudflareApiRoute) => boolean

/** @description A route of one video, given the video (`/stream/:uid/…`). */
export type VideoHandler = (route: CloudflareApiRoute, video: FakeVideo) => boolean
