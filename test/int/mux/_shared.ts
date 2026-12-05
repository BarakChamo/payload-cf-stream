import { expect } from 'vitest'

import type { FakeMux } from '../../../src/testing/mux.js'
import type { FakeServerOptions } from '../../../src/testing/types.js'
/**
 * @description Shared setup of the Mux upload suites (upload.test.ts, webhook.test.ts,
 * server-upload.test.ts): Mux creates an asset only once the file has arrived.
 */
import { defined } from '../../helpers/defined.js'
import { setupMuxPayload, SLUG } from '../../helpers/payload.js'
import { json } from '../_helpers.js'

export const SECRET = 'mux-whsec'

export type MuxContext = Awaited<ReturnType<typeof setupMuxPayload>>

/** @description `POST /upload` with Mux. */
export interface MuxUploadBody {
	assetId?: string
	id: number | string
	upload: { chunkSize: number; protocol: string; ref: { uploadId: string }; url: string }
}

/** @description Boots Payload with the Mux fake, verifying webhooks with `SECRET`. */
export const setupMux = async (fakeOptions: FakeServerOptions = {}): Promise<MuxContext> =>
	setupMuxPayload({
		fakeOptions,
		providerOptions: (fake) => fake.webhookOptions(SECRET),
	})

/** @description Creates a direct upload as an editor (expecting 201). */
export const upload = async (
	ctx: MuxContext,
	body: object = {},
	headers: Record<string, string> = {},
): Promise<MuxUploadBody> => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as: 'editor',
		body: { size: 10, title: 'Clip', ...body },
		headers,
	})
	expect(res.status).toBe(201)
	return json<MuxUploadBody>(res)
}

/** @description Delivers a (signed) webhook to the plugin's Mux endpoint. */
export const postWebhook = async (
	ctx: MuxContext,
	{ body, headers }: { body: string; headers: Record<string, string> },
): Promise<Response> => ctx.api('POST', `/${SLUG}/webhook/mux`, { body, headers })

/** @description The fake's record of an asset. */
export const muxAsset = (fake: FakeMux, assetId: null | string | undefined) =>
	defined(fake.assets.get(defined(assetId, 'assetId')), `asset ${assetId}`)
