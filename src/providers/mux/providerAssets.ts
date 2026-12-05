/** @description Uploads and asset changes of {@link MuxVideoProvider}. */
import type {
	AssetPatch,
	DirectUpload,
	ServerUploadInput,
	UploadInput,
	UploadResolution,
} from '../../core/provider.js'
import { isSetNumber, nonEmpty } from '../guards.js'
import { sleep, toBlob } from '../http.js'
import { MUX_CHUNK_MULTIPLE, MuxError } from './client.js'
import { isSignedAsset, muxUploadError } from './mapping.js'
import type { MuxContext } from './providerShared.js'
import { assetSettings, metaToPassthrough } from './providerShared.js'
import type { MuxAsset, MuxUpdateAssetRequest, MuxUpload } from './types.js'

const requireUploadUrl = (upload: MuxUpload): string => {
	const url = nonEmpty(upload.url)
	if (url === undefined) {
		throw new MuxError('Mux did not return an upload URL', 502)
	}
	return url
}

export const createDirectUpload = async (
	{ client, options }: MuxContext,
	input: UploadInput,
): Promise<DirectUpload> => {
	const upload = await client.createUpload({
		cors_origin: options.upload.corsOrigin ?? input.origin ?? '*',
		new_asset_settings: assetSettings(options, input),
		...(options.upload.test ? { test: true } : {}),
		timeout: options.upload.timeoutSeconds,
	})
	return {
		chunkMultiple: MUX_CHUNK_MULTIPLE,
		chunkSize: options.upload.chunkSize,
		protocol: 'put-chunked',
		ref: { uploadId: upload.id },
		url: requireUploadUrl(upload),
	}
}

export const resolveUpload = async (
	{ client }: MuxContext,
	uploadId: string,
): Promise<null | UploadResolution> => {
	let upload: MuxUpload
	try {
		upload = await client.getUpload(uploadId)
	} catch (error_) {
		if (error_ instanceof MuxError && error_.isNotFound) {
			return null
		}
		throw error_
	}
	const assetId = nonEmpty(upload.asset_id)
	if (assetId !== undefined) {
		return { assetId, uploadId }
	}
	const error = muxUploadError(upload)
	return error ? { error, uploadId } : { uploadId }
}

/**
 * @description Uploads through a direct upload (cors `*`), then waits for Mux to create the
 * asset through `resolve` (the provider's `resolveUpload`). Resolves the asset id.
 */
export const uploadFile = async (
	{ client, options }: MuxContext,
	input: ServerUploadInput,
	resolve: (uploadId: string) => Promise<null | UploadResolution>,
): Promise<string> => {
	const upload = await client.createUpload({
		cors_origin: options.upload.corsOrigin ?? '*',
		new_asset_settings: assetSettings(options, input),
		...(options.upload.test ? { test: true } : {}),
		timeout: options.upload.timeoutSeconds,
	})
	await client.putFile(requireUploadUrl(upload), toBlob(input.file), options.upload.chunkSize)
	const deadline = Date.now() + options.upload.serverUploadTimeoutMs
	// Mux asks clients not to poll more than once a second.
	let delay = 1000
	for (;;) {
		const resolved = await resolve(upload.id)
		const assetId = nonEmpty(resolved?.assetId)
		if (assetId !== undefined) {
			return assetId
		}
		if (!resolved || resolved.error) {
			throw new MuxError(
				`Mux did not create an asset for upload ${upload.id}: ${resolved?.error?.message ?? 'upload not found'}`,
				502,
			)
		}
		if (Date.now() > deadline) {
			throw new MuxError(`Mux did not create an asset for upload ${upload.id} in time`, 504)
		}
		await sleep(delay)
		delay = Math.min(delay * 2, 2000)
	}
}

/**
 * @description Switches an asset between public and signed playback: adds a playback id with the
 * new policy, then deletes the ones with the old policy (Mux can't change a playback id's
 * policy).
 */
export const setPlaybackPolicy = async (
	{ client }: MuxContext,
	asset: MuxAsset,
	policy: 'public' | 'signed',
): Promise<MuxAsset> => {
	const ids = asset.playback_ids ?? []
	const keep =
		ids.find((p) => p.policy === policy) ?? (await client.createPlaybackId(asset.id, policy))
	const old = ids.filter((p) => p.policy !== policy && p.policy !== 'drm')
	for (const p of old) {
		await client.deletePlaybackId(asset.id, p.id).catch((error: unknown) => {
			if (!(error instanceof MuxError && error.isNotFound)) {
				throw error
			}
		})
	}
	return {
		...asset,
		playback_ids: [
			...ids.filter((p) => p.policy === 'drm' || p.policy === policy),
			...(ids.includes(keep) ? [] : [keep]),
		],
	}
}

/** @description The update request for a patch (empty: nothing to send). */
const updateRequest = (asset: MuxAsset, patch: AssetPatch): MuxUpdateAssetRequest => {
	const body: MuxUpdateAssetRequest = {}
	if (patch.title !== undefined || patch.meta !== undefined) {
		body.meta = { ...asset.meta, title: (patch.title ?? '').slice(0, 512) }
		const passthrough = metaToPassthrough(patch.meta)
		if (passthrough !== undefined || nonEmpty(asset.passthrough) !== undefined) {
			body.passthrough = passthrough ?? ''
		}
	}
	// Mux only takes a poster time on a ready asset, below its duration (400 otherwise). Until it's
	// ready, the time is applied when the asset becomes ready (the core pushes it then).
	if (typeof patch.thumbnailTime === 'number' && asset.status === 'ready') {
		const duration = asset.duration
		body.thumbnail_time = isSetNumber(duration)
			? Math.min(Math.max(0, patch.thumbnailTime), Math.max(0, duration - 0.1))
			: Math.max(0, patch.thumbnailTime)
	}
	return body
}

/** @description Applies a patch; resolves the updated asset, or `null` when nothing changed. */
export const updateAsset = async (
	context: MuxContext,
	assetId: string,
	patch: AssetPatch,
): Promise<MuxAsset | null> => {
	const { client } = context
	let asset = await client.getAsset(assetId)
	let changed = false
	const body = updateRequest(asset, patch)
	if (Object.keys(body).length > 0) {
		asset = await client.updateAsset(assetId, body)
		changed = true
	}
	// `null` clears it: Mux then picks its default frame (`0` is a valid time, so clearing has its own endpoint).
	if (patch.thumbnailTime === null && typeof asset.thumbnail_time === 'number') {
		await client.deleteThumbnailTime(assetId)
		const { thumbnail_time: _cleared, ...rest } = asset
		asset = rest
		changed = true
	}
	if (patch.signedPlayback !== undefined && patch.signedPlayback !== isSignedAsset(asset)) {
		asset = await setPlaybackPolicy(context, asset, patch.signedPlayback ? 'signed' : 'public')
		changed = true
	}
	return changed ? asset : null
}

const noUpload = (): null => null

/** @description Deletes an asset, or cancels an upload that has no asset yet. */
export const deleteAsset = async (
	{ client }: MuxContext,
	ref: { assetId?: null | string; uploadId?: null | string },
): Promise<void> => {
	const assetId = nonEmpty(ref.assetId)
	if (assetId !== undefined) {
		await client.deleteAsset(assetId)
		return
	}
	const uploadId = nonEmpty(ref.uploadId)
	if (uploadId === undefined) {
		return
	}
	try {
		await client.cancelUpload(uploadId)
	} catch (error) {
		if (error instanceof MuxError && error.isNotFound) {
			return
		}
		// The file may have arrived meanwhile: delete the asset it became.
		const upload = await client.getUpload(uploadId).catch(noUpload)
		const uploadedAssetId = nonEmpty(upload?.asset_id)
		if (uploadedAssetId !== undefined) {
			await client.deleteAsset(uploadedAssetId)
			return
		}
		throw error
	}
}
