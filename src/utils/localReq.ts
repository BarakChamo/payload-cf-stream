import type { Payload, PayloadRequest } from 'payload'
// oxlint-disable-next-line import/no-namespace -- the export set differs between Payload 3 and 4; a named import of a missing export fails at module link time, so it is probed at runtime
import * as payloadExports from 'payload'

type RequestFactory = (...args: unknown[]) => Promise<PayloadRequest>

/** @description A runtime export of the installed `payload` package (which differ between 3 and 4). */
export const payloadExport = (name: string): unknown => Reflect.get(payloadExports, name)

const isRequestFactory = (value: unknown): value is RequestFactory => typeof value === 'function'

/**
 * @description Creates a server-side (Local API) request on both Payload 3 and Payload 4.
 *
 * - Payload 3: `createLocalReq(options, payload)`
 * - Payload 4: `createPayloadRequest({ payload, ...options })` (in v3 that name builds a request from
 *   a web Request, so we must check for `createLocalReq` first).
 */
export const createLocalRequest = async (
	payload: Payload,
	options: { context?: Record<string, unknown>; user?: PayloadRequest['user'] } = {},
): Promise<PayloadRequest> => {
	const v3 = payloadExport('createLocalReq')
	if (isRequestFactory(v3)) {
		return v3(options, payload)
	}
	const v4 = payloadExport('createPayloadRequest')
	if (isRequestFactory(v4)) {
		return v4({ ...options, payload })
	}
	throw new Error(
		'[payload-video-streaming] unsupported Payload version: cannot create a local request',
	)
}
