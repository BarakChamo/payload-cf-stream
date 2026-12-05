/**
 * @description Typed helpers for the integration suites in test/int. Response bodies and documents
 * cross an untyped boundary (JSON, Payload's untyped plugin collection); these helpers are the one
 * place that boundary is typed, so each test states the shape it reads instead of falling back to
 * `any`.
 */
import type { Payload } from 'payload'

import type { PlaybackUrls } from '../../src/core/provider.js'
import type { VideoDoc, VideoPlayback } from '../../src/types.js'
import { defined } from '../helpers/defined.js'
import { SLUG } from '../helpers/payload.js'
import { typed } from '../helpers/typed.js'

/**
 * @description A video document as read back in a test: the plugin's fields, plus whatever extra
 * fields a suite configures (read as `unknown`).
 */
export type Doc = Record<string, unknown> & VideoDoc

/** @description `{ doc }`, the body of the sync, import and similar endpoints. */
export interface DocResponse {
	doc: Doc
}

/** @description Payload's error body. */
export interface ErrorResponse {
	errors?: { data?: unknown; message: string }[]
	error?: string
	message?: string
}

/** @description The body of `POST /videos/upload`. */
export interface UploadResponse {
	assetId?: null | string
	id: number | string
	provider: string
	upload: {
		expiresAt?: string
		headers?: Record<string, string>
		protocol: string
		ref: { assetId?: null | string; uploadId?: null | string }
		url: string
	}
}

/** @description Parses a response body as `T`. */
export const json = async <T>(res: Response): Promise<T> => {
	const body: unknown = await res.json()
	return typed<T>(body)
}

/** @description Reads a video document (bypassing access control), typed. */
export const readDoc = async (ctx: { payload: Payload }, id: number | string): Promise<Doc> =>
	typed<Doc>(await ctx.payload.findByID({ id, collection: SLUG, overrideAccess: true }))

/** @description Types a document returned by the Local API for the plugin's collection. */
export const asDoc = (value: unknown): Doc => typed<Doc>(value)

/**
 * @description Deletes every video document (bypassing access control), with `context` on each
 * delete (e.g. `SKIP_SYNC`).
 */
export const deleteAllDocs = async (
	ctx: { payload: Payload },
	context?: Record<string, unknown>,
): Promise<void> => {
	const { docs } = await ctx.payload.find({
		collection: SLUG,
		limit: 0,
		overrideAccess: true,
		pagination: false,
	})
	for (const doc of docs.map((d) => asDoc(d))) {
		await ctx.payload.delete({
			id: doc.id,
			collection: SLUG,
			overrideAccess: true,
			...(context === undefined ? {} : { context }),
		})
	}
}

/** @description Cleans up a test context in `afterAll`, if `beforeAll` got as far as creating it. */
export const cleanup = async (ctx: undefined | { cleanup: () => Promise<void> }): Promise<void> => {
	await ctx?.cleanup()
}

/** @description `value`, with `undefined` folded into `null` (Payload stores absent values as null). */
export const orNull = <T>(value: null | T | undefined): null | T => value ?? null

/** @description Whether a request's user has `role` (the harness's users carry a `role` field). */
export const hasRole = (user: unknown, role: string): boolean =>
	typeof user === 'object' && user !== null && 'role' in user && user.role === role

/** @description The first error message of a Payload error body (`{ errors: [{ message }] }`). */
export const firstError = (body: { errors?: { message: string }[] }): string =>
	defined(body.errors?.[0], 'an error in the response').message

/** @description The HTTP status of a pending response. */
export const statusOf = async (response: Promise<Response>): Promise<number> => {
	const res = await response
	return res.status
}

/** @description The HTTP status of fetching `url` (e.g. a playback URL against the fake). */
export const fetchStatus = async (url: string): Promise<number> => statusOf(fetch(url))

/** @description The body of a pending response, parsed as `T`. */
export const jsonOf = async <T>(response: Promise<Response>): Promise<T> => json<T>(await response)

/** @description The URLs of a playback result, which the test requires to be present. */
export const urlsOf = (playback: null | undefined | VideoPlayback): PlaybackUrls =>
	defined(defined(playback, 'playback').urls, 'playback URLs')
