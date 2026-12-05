/**
 * @description Shared by the live Mux tests (mux*.test.ts): credentials from the environment
 * (MUX_TOKEN_ID + MUX_TOKEN_SECRET; a token with Mux Video read/write, plus System write unless
 * MUX_SIGNING_KEY_ID + MUX_SIGNING_KEY_PRIVATE are set) and a suite fixture that creates the
 * client, provider and (when needed) a signing key, and deletes everything the suite created in
 * teardown.
 */
import { setTimeout as sleep } from 'node:timers/promises'

import { afterAll, beforeAll } from 'vitest'

import { MuxClient } from '../../src/providers/mux/client.js'
import type { MuxVideoOptions } from '../../src/providers/mux/options.js'
import { muxVideo } from '../../src/providers/mux/provider.js'
import type { MuxVideoProvider } from '../../src/providers/mux/provider.js'
import type { MuxAsset } from '../../src/providers/mux/types.js'
import { defined } from '../helpers/defined.js'
import { hasEnv, isSet, pollStatus } from './live.shared.js'

export const enabled = hasEnv('MUX_TOKEN_ID', 'MUX_TOKEN_SECRET')

/** @description Mux's CDN may need a moment after a playback id or rendition changes. */
export const pollMux = async (url: string, expected: number[]): Promise<number> =>
	pollStatus(url, expected, 120_000)

export interface LiveMux {
	/** @description Assets to delete in teardown. */
	readonly assets: Set<string>
	readonly client: MuxClient
	readonly mux: MuxVideoProvider
	readonly options: MuxVideoOptions
	/** @description Direct uploads to cancel in teardown. */
	readonly uploads: Set<string>
	readonly waitReady: (assetId: string, timeoutMs?: number) => Promise<MuxAsset>
}

const configuredSigningKey = (): MuxVideoOptions['signingKey'] => {
	const keyId = process.env.MUX_SIGNING_KEY_ID
	const privateKey = process.env.MUX_SIGNING_KEY_PRIVATE
	return isSet(keyId) && isSet(privateKey) ? { keyId, privateKey } : undefined
}

/**
 * @description Registers the suite's beforeAll/afterAll (call it inside the gated describe) and
 * returns accessors for what beforeAll creates.
 */
export const useLiveMux = (): LiveMux => {
	const assets = new Set<string>()
	const uploads = new Set<string>()
	let client: MuxClient | undefined
	let createdKeyId: null | string = null
	let options: MuxVideoOptions | undefined
	let mux: MuxVideoProvider | undefined

	beforeAll(async () => {
		const tokenId = defined(process.env.MUX_TOKEN_ID, 'MUX_TOKEN_ID')
		const tokenSecret = defined(process.env.MUX_TOKEN_SECRET, 'MUX_TOKEN_SECRET')
		client = new MuxClient({ tokenId, tokenSecret })
		let signingKey = configuredSigningKey()
		if (!signingKey) {
			const key = await client.createSigningKey()
			createdKeyId = key.id
			signingKey = { keyId: key.id, privateKey: defined(key.private_key, 'private_key') }
		}
		options = {
			signingKey,
			tokenId,
			tokenSecret,
			upload: { serverUploadTimeoutMs: 120_000, test: true },
		}
		mux = muxVideo(options)
	})

	afterAll(async () => {
		if (!client) {
			return
		}
		for (const id of uploads) {
			await client.cancelUpload(id).catch(() => {})
		}
		for (const id of assets) {
			await client.deleteAsset(id).catch(() => {})
		}
		if (createdKeyId !== null) {
			await client.deleteSigningKey(createdKeyId).catch(() => {})
		}
	})

	const live: LiveMux = {
		assets,
		get client() {
			return defined(client, 'Mux client')
		},
		get mux() {
			return defined(mux, 'Mux provider')
		},
		get options() {
			return defined(options, 'Mux options')
		},
		uploads,
		waitReady: async (assetId, timeoutMs = 300_000) => {
			const start = Date.now()
			while (Date.now() - start < timeoutMs) {
				const asset = await live.client.getAsset(assetId)
				if (asset.status === 'errored') {
					throw new Error(
						`Asset ${assetId} failed: ${asset.errors?.type} ${asset.errors?.messages?.join('; ')}`,
					)
				}
				if (asset.status === 'ready') {
					return asset
				}
				await sleep(3000)
			}
			throw new Error(`Asset ${assetId} not ready after ${timeoutMs}ms`)
		},
	}
	return live
}
