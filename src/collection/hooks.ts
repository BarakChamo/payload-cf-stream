import type { PayloadRequest, RequestContext } from 'payload'

import { hasText } from '../endpoints/shared.js'
import type { VideoService } from '../service.js'
import { SKIP_SYNC_CONTEXT_KEY } from '../service.js'
import type { VideoDoc, VideoStatusChangeArgs } from '../types.js'
import { isCollectionSlug, isRecord, isTruthy } from '../utils/guards.js'
import { PKG } from './adminProps.js'
import { resolvePosterImage } from './poster.js'

/** @description The arguments of the collection's `beforeChange` hook the plugin reads. */
interface BeforeChangeInput {
	context?: RequestContext
	data?: Partial<VideoDoc>
	operation: string
	originalDoc?: VideoDoc
	req: PayloadRequest
}

type Data = Partial<VideoDoc> | undefined

/** @description Fills `poster.imageUrl` from the chosen image, when the write touches the poster. */
const withPosterImage = async (
	service: VideoService,
	{ data, operation, originalDoc, req }: BeforeChangeInput,
): Promise<Data> => {
	if ((operation !== 'create' && operation !== 'update') || !isRecord(data?.poster)) {
		return data
	}
	const poster = { ...originalDoc?.poster, ...data.poster }
	return {
		...data,
		poster: { ...data.poster, imageUrl: await resolvePosterImage(service, poster, req) },
	}
}

/**
 * @description Signing is set by the provider's configuration (`signedPlayback`), the same for all
 * its videos: editors and API clients can't change it per video.
 */
const withProviderSigning = (
	service: VideoService,
	data: Data,
	{ operation, originalDoc }: BeforeChangeInput,
): Data => {
	if ((operation !== 'create' && operation !== 'update') || !data) {
		return data
	}
	const providerId = data.provider ?? originalDoc?.provider ?? service.providers.defaultId
	const provider =
		hasText(providerId) && service.providers.has(providerId)
			? service.providers.get(providerId)
			: undefined
	if (!provider || provider.capabilities.signedPlayback === 'video') {
		return data
	}
	return {
		...data,
		signedPlayback:
			operation === 'create' || !originalDoc
				? service.signedFor(provider)
				: originalDoc.signedPlayback,
	}
}

/**
 * @description Pushes edited settings to the provider _before_ the database write, so a provider
 * failure aborts the update on every database adapter (with or without transaction support). Only
 * runs for real updates – Payload 4's `validate` operation and plugin-internal writes are
 * skipped.
 */
export const beforeChangeHook =
	(service: VideoService) =>
	async (input: BeforeChangeInput): Promise<Data> => {
		const { context, operation, originalDoc, req } = input
		let data = await withPosterImage(service, input)
		const internal =
			isTruthy(context?.[SKIP_SYNC_CONTEXT_KEY]) || isTruthy(req.context[SKIP_SYNC_CONTEXT_KEY])
		if (!internal) {
			data = withProviderSigning(service, data, input)
		}
		if (operation !== 'update' || !originalDoc || internal) {
			return data
		}
		const next: VideoDoc = { ...originalDoc, ...data }
		const asset = await service.pushSettings(next, originalDoc, req)
		if (!asset) {
			return data
		}
		return {
			...data,
			// Some providers answer a change with a new playback id (Mux swaps it to switch signed playback).
			...(hasText(asset.playbackId) && asset.playbackId !== next.playbackId
				? { playbackId: asset.playbackId }
				: {}),
			// Keep the provider's latest state (e.g. Bunny's thumbnail file after a poster change).
			...(asset.providerData ? { providerData: asset.providerData } : {}),
		}
	}

type LifecycleHook = ((args: VideoStatusChangeArgs) => Promise<void> | void) | undefined

/** @description Runs the hooks in order; their errors are logged, never thrown. */
const runLifecycleHooks = async (
	hooks: LifecycleHook[],
	args: VideoStatusChangeArgs,
	req: PayloadRequest,
): Promise<void> => {
	for (const hook of hooks) {
		if (hook) {
			try {
				await hook(args)
			} catch (error) {
				req.payload.logger.error({
					error,
					msg: `[${PKG}] a lifecycle hook failed for video ${String(args.doc.id)}`,
				})
			}
		}
	}
}

/**
 * @description Runs the lifecycle hooks when `status` changes. Their errors are logged, never
 * thrown.
 */
export const afterChangeHook =
	(service: VideoService) =>
	async ({
		doc,
		operation,
		previousDoc,
		req,
	}: {
		doc: VideoDoc
		operation: string
		previousDoc?: VideoDoc
		req: PayloadRequest
	}): Promise<VideoDoc> => {
		const { afterStatusChange, onError, onReady } = service.options.hooks
		if (!afterStatusChange && !onError && !onReady) {
			return doc
		}
		const previous = operation === 'create' ? undefined : previousDoc
		const previousStatus = previous?.status ?? null
		if (!doc.status || doc.status === previousStatus) {
			return doc
		}
		const args: VideoStatusChangeArgs = {
			doc,
			previousDoc: previous,
			previousStatus,
			req,
			status: doc.status,
		}
		const hooks: LifecycleHook[] = [
			afterStatusChange,
			doc.status === 'ready' ? onReady : undefined,
			doc.status === 'error' ? onError : undefined,
		]
		// Status changes mostly come from the plugin's own silent writes. Their "don't push" flag must not
		// reach writes the hooks make (e.g. a title change), or those would never reach the provider.
		const skipSync = req.context[SKIP_SYNC_CONTEXT_KEY]
		Reflect.deleteProperty(req.context, SKIP_SYNC_CONTEXT_KEY)
		try {
			await runLifecycleHooks(hooks, args, req)
		} finally {
			if (skipSync !== undefined) {
				req.context[SKIP_SYNC_CONTEXT_KEY] = skipSync
			}
		}
		return doc
	}

/** @description Cancels an upload that never became an asset (two-step providers such as Mux). */
const cancelUpload = async (
	provider: ReturnType<VideoService['providerFor']>,
	uploadId: string,
	req: PayloadRequest,
): Promise<void> => {
	await provider.deleteAsset({ uploadId }).catch((error: unknown) => {
		req.payload.logger.warn({
			error,
			msg: `[${PKG}] failed to cancel ${provider.label} upload ${uploadId}`,
		})
	})
}

/** @description Deletes the provider asset of a deleted document (unless another still uses it). */
export const afterDeleteHook =
	(service: VideoService) =>
	async ({ doc, req }: { doc: VideoDoc; req: PayloadRequest }): Promise<VideoDoc> => {
		if (
			!service.options.deleteFromProvider ||
			!hasText(doc.provider) ||
			!service.providers.has(doc.provider)
		) {
			return doc
		}
		const provider = service.providerFor(doc)
		const replacedAssetId = doc.replacedAssetId
		if (hasText(replacedAssetId)) {
			await provider
				.deleteAsset({ assetId: replacedAssetId })
				.catch(async (error: unknown) =>
					service.recordFailedDelete(provider, replacedAssetId, error, req),
				)
		}
		if (!hasText(doc.assetId)) {
			if (hasText(doc.uploadId)) {
				await cancelUpload(provider, doc.uploadId, req)
			}
			return doc
		}
		// Another document may still reference the same asset (e.g. after a manual copy).
		const collection = service.collectionSlug
		if (!isCollectionSlug(req.payload, collection)) {
			throw new Error(`[${PKG}] collection "${collection}" is not registered`)
		}
		const others = await req.payload.count({
			collection,
			overrideAccess: true,
			req,
			where: {
				and: [{ provider: { equals: doc.provider } }, { assetId: { equals: doc.assetId } }],
			},
		})
		if (others.totalDocs > 0) {
			return doc
		}
		try {
			await provider.deleteAsset({
				assetId: doc.assetId,
				playbackId: doc.playbackId,
				uploadId: doc.uploadId,
			})
		} catch (error) {
			// Not retried here: the next `cleanupOrphans()` run deletes it.
			req.payload.logger.error({
				error,
				msg: `[${PKG}] failed to delete ${provider.label} video ${doc.assetId}; the next orphan cleanup deletes it`,
			})
			await service.recordFailedDelete(provider, doc.assetId, error, req)
		}
		return doc
	}
