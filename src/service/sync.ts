import type { PayloadRequest, Where } from 'payload'

import type { NeutralAsset, ProviderRef, VideoProvider } from '../core/provider.js'
import { SETTLED_STATUSES } from '../core/status.js'
import type { VideoService } from '../service.js'
import type { AdoptExistingResult, SyncPendingResult, VideoDoc } from '../types.js'
import { updateDocSilently } from './docs.js'
import { assetToDocData, filled, PKG, refOf, unsupported, untyped } from './shared.js'
import { reconcileSigning } from './signing.js'
import { createDocForAsset } from './uploads.js'

/**
 * @description Providers that need the duration to place the poster (Cloudflare) get it once the
 * video is ready.
 */
const applyPosterFrame = async (
	provider: VideoProvider,
	asset: NeutralAsset,
	target: VideoDoc,
	req: PayloadRequest,
): Promise<NeutralAsset> => {
	const wanted = target.thumbnailTime
	if (
		asset.status !== 'ready' ||
		target.status === 'ready' ||
		!provider.capabilities.thumbnailTime ||
		typeof wanted !== 'number' ||
		(typeof asset.thumbnailTime === 'number' && !(Math.abs(asset.thumbnailTime - wanted) > 0.05))
	) {
		return asset
	}
	try {
		return (
			(await provider.updateAsset(
				{ ...refOf(target), assetId: asset.assetId },
				{ thumbnailTime: wanted },
				{ duration: asset.duration },
			)) ?? asset
		)
	} catch (error) {
		req.payload.logger.warn({
			error,
			msg: `[${PKG}] could not set the poster frame of ${asset.assetId}`,
		})
		return asset
	}
}

/** @description Deletes the asset a ready replacement upload superseded. */
const deleteReplaced = async (
	service: VideoService,
	provider: VideoProvider,
	replaced: string,
	req: PayloadRequest,
): Promise<void> => {
	if (!service.options.deleteFromProvider) {
		return
	}
	await provider.deleteAsset({ assetId: replaced }).catch(async (error: unknown) => {
		req.payload.logger.warn({
			error,
			msg: `[${PKG}] failed to delete replaced video ${replaced}`,
		})
		return service.recordFailedDelete(provider, replaced, error, req)
	})
}

export const applyAsset = async (
	service: VideoService,
	provider: VideoProvider,
	assetArg: NeutralAsset,
	context: { doc?: null | VideoDoc; ref: ProviderRef; req: PayloadRequest },
): Promise<null | VideoDoc> => {
	const { ref, req } = context
	const target =
		context.doc ??
		(await service.findDocByAsset(provider.id, { ...ref, assetId: assetArg.assetId }, req))
	if (!target) {
		return null
	}
	const wanted = target.thumbnailTime
	let asset = await applyPosterFrame(provider, assetArg, target, req)
	asset = await reconcileSigning(service, provider, asset, refOf(target), req)

	const data = assetToDocData(provider.id, asset)
	if (data.thumbnailTime === null && typeof wanted === 'number' && asset.status !== 'ready') {
		// Not known until the video is ready: keep the requested position so it can be applied then.
		delete data.thumbnailTime
	}
	if (filled(target.uploadId) && !filled(target.assetId)) {
		data.uploadId = target.uploadId
	}
	const replaced = target.replacedAssetId
	if (asset.readyToStream && filled(replaced) && replaced !== asset.assetId) {
		await deleteReplaced(service, provider, replaced, req)
		data.replacedAssetId = null
	}
	return service.updateDocSilently(target.id, data, req)
}

/**
 * @description Fetches a document's asset, resolving a pending upload first (Mux). Resolves `undefined` while
 * the upload has no asset yet and `null` when the asset (or upload) no longer exists.
 */
export const fetchAsset = async (
	service: VideoService,
	provider: VideoProvider,
	doc: VideoDoc,
	req: PayloadRequest,
): Promise<NeutralAsset | null | undefined> => {
	let ref = refOf(doc)
	if (!filled(ref.assetId) && filled(ref.uploadId) && provider.resolveUpload) {
		const resolved = await provider.resolveUpload(ref.uploadId)
		if (!resolved) {
			return null
		}
		const { error, ...resolvedRef } = resolved
		ref = { ...ref, ...resolvedRef }
		if (!filled(ref.assetId)) {
			await service.updateDocSilently(
				doc.id,
				{
					lastSyncedAt: new Date().toISOString(),
					// The upload will never become a video (cancelled, expired, failed).
					...(error
						? {
								error: { code: error.code, message: error.message },
								readyToStream: false,
								status: 'error' as const,
							}
						: {}),
				},
				req,
			)
			return undefined
		}
	}
	if (!filled(ref.assetId)) {
		return undefined
	}
	return provider.getAsset(ref)
}

/**
 * @description Marks a document whose asset no longer exists at its provider (e.g. deleted in the
 * provider's dashboard).
 */
export const markMissing = async (
	service: VideoService,
	provider: VideoProvider,
	doc: VideoDoc,
	req: PayloadRequest,
): Promise<void> => {
	await updateDocSilently(
		service.collectionSlug,
		doc.id,
		{
			error: { code: 'notFound', message: `The video no longer exists on ${provider.label}` },
			lastSyncedAt: new Date().toISOString(),
			readyToStream: false,
			status: 'error',
		},
		req,
	)
}

/** @description Whether a document points at a provider asset or pending upload. */
export const hasVideo = (doc: VideoDoc): boolean => filled(doc.assetId) || filled(doc.uploadId)

export const syncPending = async (
	service: VideoService,
	{ limit, where }: { limit: number; where?: Where },
	req: PayloadRequest,
): Promise<SyncPendingResult> => {
	const { docs } = await req.payload.find({
		collection: untyped(service.collectionSlug),
		depth: 0,
		limit,
		overrideAccess: true,
		pagination: false,
		req,
		sort: 'updatedAt',
		where: {
			and: [
				{ or: [{ assetId: { exists: true } }, { uploadId: { exists: true } }] },
				{ or: [{ status: { not_in: [...SETTLED_STATUSES] } }, { status: { exists: false } }] },
				...(where ? [where] : []),
			],
		},
	})
	const found: VideoDoc[] = docs
	const result: SyncPendingResult = { checked: 0, failed: 0, missing: 0 }
	for (const doc of found.filter((d) => hasVideo(d))) {
		result.checked += 1
		try {
			const provider = service.providerFor(doc)
			const asset = await fetchAsset(service, provider, doc, req)
			if (asset === null) {
				result.missing += 1
				await markMissing(service, provider, doc, req)
			} else if (asset) {
				await service.applyAsset(provider, asset, req, doc)
			}
		} catch (error) {
			result.failed += 1
			req.payload.logger.warn({
				error,
				msg: `[${PKG}] failed to sync video ${doc.assetId ?? doc.uploadId}`,
			})
		}
	}
	return result
}

export const adoptExisting = async (
	service: VideoService,
	{ creator, provider: providerId }: { creator?: string; provider?: string },
	req: PayloadRequest,
): Promise<AdoptExistingResult> => {
	const provider = service.provider(providerId)
	if (!provider.listAssets) {
		return unsupported(service.providers, provider, 'listing existing videos')
	}
	const result: AdoptExistingResult = { created: 0, skipped: 0 }
	let cursor: string | undefined
	for (;;) {
		const page = await provider.listAssets({ creator, cursor })
		for (const asset of page.assets) {
			if (await service.findDocByAsset(provider.id, { assetId: asset.assetId }, req)) {
				result.skipped += 1
			} else {
				await createDocForAsset(service, asset, {
					data: { title: filled(asset.title) ? asset.title : asset.assetId },
					deleteAssetOnFailure: false,
					provider,
					req,
				})
				result.created += 1
			}
		}
		if (!filled(page.next) || page.next === cursor) {
			return result
		}
		cursor = page.next
	}
}
