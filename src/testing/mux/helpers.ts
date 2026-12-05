/** @description The logic behind some of the fake's public test helpers. */
import { normalizePublicUrl } from '../shared/http.js'
import type { FakeAssetInput } from '../types.js'
import { assetEventType, event, signedEvent, uploadEventType } from './events.js'
import { MuxState, publicUpload } from './state.js'
import type { FakeMuxOptions } from './types.js'

/** @description The state of a new fake, from its options. */
export const createMuxState = (options: FakeMuxOptions): MuxState =>
	new MuxState(options.tokenId ?? 'fake-token-id', options.tokenSecret ?? 'fake-token-secret', {
		autoProcess: options.autoProcess ?? true,
		enforceChunkMultiple: options.enforceChunkMultiple ?? true,
		hlsFixtureDir: options.hlsFixtureDir,
		port: options.port ?? 0,
		processingDelayMs: options.processingDelayMs ?? 300,
		publicUrl: normalizePublicUrl(options.publicUrl),
	})

/** @description Creates an asset directly, bypassing uploads. */
export const addAsset = (
	state: MuxState,
	input: FakeAssetInput,
): { assetId: string; playbackId: string } => {
	const { createdAt, creator, title } = input
	const asset = state.newAsset({
		meta: {
			...(title === undefined || title === '' ? {} : { title }),
			...(creator === undefined || creator === '' ? {} : { creator_id: creator }),
		},
		playback_policies: [input.signedPlayback === true ? 'signed' : 'public'],
	})
	if (createdAt !== undefined && createdAt !== '') {
		asset.created_at = String(Math.floor(Date.parse(createdAt) / 1000))
	}
	state.setStatus(asset.id, input.status ?? 'ready')
	const [playback] = asset.playback_ids ?? []
	if (!playback) {
		throw new Error(`FakeMux: asset ${asset.id} has no playback id`)
	}
	return { assetId: asset.id, playbackId: playback.id }
}

/** @description A signed webhook for an asset's current state, as Mux would send it. */
export const assetWebhook = (
	state: MuxState,
	assetId: string,
	secret: string,
): { body: string; headers: Record<string, string> } => {
	const asset = state.mustGet(assetId)
	return signedEvent(event(assetEventType(asset), 'asset', asset.id, asset), secret)
}

/** @description A signed `video.upload.*` webhook for an upload's current state. */
export const uploadWebhook = (
	state: MuxState,
	uploadId: string,
	secret: string,
): { body: string; headers: Record<string, string> } => {
	const upload = state.uploads.get(uploadId)
	if (!upload) {
		throw new Error(`FakeMux: unknown upload ${uploadId}`)
	}
	const data = publicUpload(upload)
	return signedEvent(event(uploadEventType(upload), 'upload', upload.id, data), secret)
}
