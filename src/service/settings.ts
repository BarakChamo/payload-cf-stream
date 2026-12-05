import type { PayloadRequest } from 'payload'

import type {
	AssetPatch,
	NeutralAsset,
	ProviderCapabilities,
	VideoProvider,
} from '../core/provider.js'
import { posterCapabilities } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { filled, PKG, refOf } from './shared.js'

type Changed = (key: keyof VideoDoc) => boolean

/** @description The editable settings that changed, as a provider patch. */
const settingsPatch = (
	caps: ProviderCapabilities,
	doc: VideoDoc,
	changed: Changed,
): Parameters<VideoProvider['updateAsset']>[1] => {
	const patch: Parameters<VideoProvider['updateAsset']>[1] = {}
	if (caps.signedPlayback === 'video' && changed('signedPlayback')) {
		patch.signedPlayback = Boolean(doc.signedPlayback)
	}
	if (caps.allowedOrigins && changed('allowedOrigins')) {
		patch.allowedOrigins = doc.allowedOrigins ?? []
	}
	if (caps.thumbnailTime && changed('thumbnailTime')) {
		// Cleared in the admin: clear it at the provider too, or the next sync would bring the old time back.
		patch.thumbnailTime = typeof doc.thumbnailTime === 'number' ? doc.thumbnailTime : null
	}
	if (changed('title') || changed('meta')) {
		patch.meta = doc.meta ?? {}
		patch.title = doc.title ?? undefined
	}
	return patch
}

/**
 * @description For providers that store the poster themselves (Bunny): the chosen thumbnail, or the
 * editor's image, when the poster changed.
 */
const posterPatchOf = (
	caps: ProviderCapabilities,
	doc: VideoDoc,
	changed: Changed,
): AssetPatch['poster'] | undefined => {
	if (posterCapabilities(caps).posterFrame !== 'choices' || !changed('poster')) {
		return undefined
	}
	const poster = doc.poster
	if (poster?.mode === 'image' && filled(poster.imageUrl)) {
		return { imageUrl: poster.imageUrl }
	}
	const choice = poster?.choice ?? 0
	if (poster?.mode !== 'image' && choice !== 0 && !Number.isNaN(choice)) {
		return { choice }
	}
	return undefined
}

/**
 * @description Pushes a poster change. A poster image the provider can't fetch doesn't fail the
 * save.
 */
const pushPoster = async (
	provider: VideoProvider,
	doc: VideoDoc,
	posterPatch: NonNullable<AssetPatch['poster']>,
	context: { asset: NeutralAsset | null; req?: PayloadRequest },
): Promise<NeutralAsset | null> => {
	try {
		return (
			(await provider.updateAsset(
				refOf(doc),
				{ poster: posterPatch },
				{ duration: doc.duration },
			)) ?? context.asset
		)
	} catch (error) {
		if (!('imageUrl' in posterPatch)) {
			throw error
		}
		// The provider fetches the image itself, which fails for private or local URLs. The plugin's own
		// URLs still use the image, so don't block the save.
		context.req?.payload.logger.warn({
			error,
			msg: `[${PKG}] ${provider.label} could not fetch the poster image ${posterPatch.imageUrl}; its own player keeps the previous thumbnail`,
		})
		return context.asset
	}
}

export const pushSettings = async (
	service: VideoService,
	doc: VideoDoc,
	previousDoc?: VideoDoc,
	req?: PayloadRequest,
): Promise<NeutralAsset | null> => {
	if (!filled(doc.assetId)) {
		return null
	}
	const provider = service.providerFor(doc)
	const caps = provider.capabilities
	const changed: Changed = (key) =>
		JSON.stringify(doc[key] ?? null) !== JSON.stringify(previousDoc?.[key] ?? null)
	const patch = settingsPatch(caps, doc, changed)
	const posterPatch = posterPatchOf(caps, doc, changed)
	let asset: NeutralAsset | null = null
	if (Object.keys(patch).length > 0) {
		asset = await provider.updateAsset(refOf(doc), patch, { duration: doc.duration })
	}
	if (posterPatch) {
		asset = await pushPoster(provider, doc, posterPatch, { asset, req })
	}
	return asset
}
