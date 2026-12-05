/** @description Mux's response shapes and the context every route of the fake receives. */
import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { MuxAsset } from '../../providers/mux/types.js'
import { sendJson } from '../shared/http.js'
import type { MuxState } from './state.js'

export const CORS = {
	'access-control-allow-headers': '*',
	'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
	'access-control-allow-origin': '*',
	'access-control-expose-headers': 'Range',
}

export const muxError = (
	type: string,
	...messages: string[]
): { error: { messages: string[]; type: string } } => ({ error: { messages, type } })

/** @description Answers a Mux error. */
export const sendError = (
	res: ServerResponse,
	status: number,
	type: string,
	message: string,
	headers: Record<string, string> = {},
): void => {
	sendJson(res, status, muxError(type, message), headers)
}

/** @description Answers `invalid_parameters` (400). */
export const sendInvalid = (res: ServerResponse, message: string): true => {
	sendError(res, 400, 'invalid_parameters', message)
	return true
}

/** @description Answers `not_found` (404). */
export const sendNotFound = (res: ServerResponse, message = 'Not Found'): true => {
	sendError(res, 404, 'not_found', message)
	return true
}

/** @description Answers 204 No Content. */
export const sendNoContent = (res: ServerResponse): true => {
	res.writeHead(204)
	res.end()
	return true
}

/** @description Mux-style ids: long, URL-safe, alphanumeric. */
export const newId = (): string => randomBytes(18).toString('base64url').replaceAll(/[-_]/gu, 'x')

export interface MuxRoute {
	method: string
	req: IncomingMessage
	res: ServerResponse
	state: MuxState
	url: URL
}

/**
 * @description A route handler: answers and resolves true, or resolves false to let the next one
 * try.
 */
export type MuxHandler = (route: MuxRoute) => Promise<boolean>

/** @description A `/video/v1/…` request once authorized and parsed. */
export interface MuxApiRoute extends MuxRoute {
	body: Record<string, unknown>
	/** @description Path segments after `/video/v1/`. */
	segments: string[]
}

export type MuxApiHandler = (route: MuxApiRoute) => boolean

/** @description A route of one asset (`/video/v1/assets/:id/…`), given the asset. */
export type AssetHandler = (route: MuxApiRoute, asset: MuxAsset) => boolean
