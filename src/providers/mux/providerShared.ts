/** @description Helpers shared by the {@link MuxVideoProvider} modules. */
import type { AssetSettings, ProviderRef } from '../../core/provider.js'
import { isRecord, nonEmpty } from '../guards.js'
import type { MuxClient } from './client.js'
import { usesLegacyMp4Support, muxOverlayInput } from './mapping.js'
import type { ResolvedMuxVideoOptions } from './options.js'
import type { MuxAsset, MuxNewAssetSettings } from './types.js'

export interface MuxContext {
	client: MuxClient
	options: ResolvedMuxVideoOptions
}

export const PKG = 'payload-video-streaming'
/**
 * @description Mux limits: `passthrough` 255 characters, `meta.title` 512, `meta.creator_id` /
 * `external_id` 128.
 */
const PASSTHROUGH_MAX = 255

export const httpError = (status: number, message: string): Error =>
	Object.assign(new Error(`[${PKG}] mux: ${message}`), { status })

export const requireAssetId = (ref: ProviderRef): string => {
	const assetId = nonEmpty(ref.assetId)
	if (assetId === undefined) {
		throw httpError(409, 'this video has no Mux asset yet (the upload has not finished)')
	}
	return assetId
}

/**
 * @description A stored `providerData` as the Mux asset it was written from (`muxAssetToNeutral`).
 * Its fields are read defensively by the mapping helpers.
 */
const isStoredAsset = (value: unknown): value is MuxAsset => isRecord(value)

export const storedAsset = (providerData: unknown): MuxAsset | undefined =>
	isStoredAsset(providerData) ? providerData : undefined

/**
 * @description Downloads are static renditions, which Mux doesn't allow on assets that still use
 * the deprecated `mp4_support` (e.g. adopted from an older integration). Switching is left to the
 * owner: it deletes the existing MP4s, whose URLs may be in use elsewhere.
 */
export const assertStaticRenditions = (asset: MuxAsset): void => {
	if (usesLegacyMp4Support(asset)) {
		throw httpError(
			409,
			`this video's Mux asset (${asset.id}) makes its MP4s with Mux's deprecated \`mp4_support\` ("${asset.mp4_support}"), ` +
				'which Mux does not allow alongside the static renditions this plugin manages downloads with. ' +
				`To manage its downloads here, set \`mp4_support\` to \`none\` (PUT /video/v1/assets/${asset.id}/mp4-support with {"mp4_support":"none"}; ` +
				'this deletes its current MP4 files), then enable downloads again.',
		)
	}
}

export const languageName = (language: string): string => {
	try {
		return new Intl.DisplayNames(['en'], { type: 'language' }).of(language) ?? language
	} catch {
		return language
	}
}

/**
 * @description The plugin's `meta` object, stored as JSON in the asset's `passthrough` (max 255
 * characters).
 */
export const metaToPassthrough = (
	meta: Record<string, unknown> | undefined,
): string | undefined => {
	if (!meta || Object.keys(meta).length === 0) {
		return undefined
	}
	const json = JSON.stringify(meta)
	if (json.length > PASSTHROUGH_MAX) {
		throw httpError(
			400,
			`\`meta\` is stored in the Mux asset's passthrough, which holds at most ${PASSTHROUGH_MAX} characters as JSON`,
		)
	}
	return json
}

/** @description `new_asset_settings` / create-asset settings for the plugin's neutral settings. */
export const assetSettings = (
	options: ResolvedMuxVideoOptions,
	input: AssetSettings & { docId?: number | string },
): MuxNewAssetSettings => {
	const title = nonEmpty(input.title)
	const creator = nonEmpty(input.creator)
	const meta = {
		...(title === undefined ? {} : { title: title.slice(0, 512) }),
		...(creator === undefined ? {} : { creator_id: creator.slice(0, 128) }),
		...(input.docId === undefined ? {} : { external_id: String(input.docId).slice(0, 128) }),
	}
	const { upload } = options
	const passthrough = nonEmpty(metaToPassthrough(input.meta))
	return {
		// Uploads have no video input: the file is the video, so the overlay is the only input.
		...(input.watermark ? { inputs: [muxOverlayInput(input.watermark)] } : {}),
		...(Object.keys(meta).length > 0 ? { meta } : {}),
		...(upload.maxResolutionTier === undefined
			? {}
			: { max_resolution_tier: upload.maxResolutionTier }),
		...(passthrough === undefined ? {} : { passthrough }),
		playback_policies: [input.signedPlayback ? 'signed' : 'public'],
		...(upload.test ? { test: true } : {}),
		...(upload.videoQuality === undefined ? {} : { video_quality: upload.videoQuality }),
	}
}
