import type { APIResponse, Response } from '@playwright/test'

import { typed } from '../helpers/typed.js'

/**
 * @description Reads a response body as the shape the test expects from the dev app. The suites
 * assert on the result, so this is the single typed boundary for their untyped JSON.
 */
export const readJson = async <T>(res: APIResponse | Response): Promise<T> => {
	const body: unknown = await res.json()
	return typed<T>(body)
}

/** @description Awaits a request and reads its JSON body (see `readJson`). */
export const fetchJson = async <T>(request: Promise<APIResponse>): Promise<T> => {
	const res = await request
	return readJson<T>(res)
}

/** @description Awaits a request and returns its HTTP status. */
export const statusOf = async (request: Promise<APIResponse | Response>): Promise<number> => {
	const res = await request
	return res.status()
}
