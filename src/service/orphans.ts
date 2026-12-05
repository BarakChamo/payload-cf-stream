import type { PayloadRequest, Where } from 'payload'

import type { NeutralAsset, VideoProvider } from '../core/provider.js'
import type { VideoStatus } from '../core/status.js'
import type { VideoService } from '../service.js'
import type { CleanupOrphansResult, OrphanVideo, VideoDoc } from '../types.js'
import { FAILED_DELETE_KV_PREFIX } from './failedDeletes.js'
import type { FailedDelete } from './failedDeletes.js'
import { DAY_MS, errorMessage, filled, httpError, ignore, PKG, untyped } from './shared.js'
import type { CleanupOrphansArgs } from './types.js'

/** @description Asset ids per reference query in `cleanupOrphans()`. */
const ORPHAN_QUERY_CHUNK = 100

type ResolveReq = (req?: PayloadRequest) => Promise<PayloadRequest>
type Found = Map<string, { asset: NeutralAsset; reason: OrphanVideo['reason'] }>

/**
 * @description Asset ids among `ids` (or upload ids among `uploadIds`) that a document
 * references.
 */
const referencedIds = async (
	service: VideoService,
	ids: string[],
	uploadIds: string[],
	req: PayloadRequest,
): Promise<Set<string>> => {
	const referenced = new Set<string>()
	for (let i = 0; i < Math.max(ids.length, uploadIds.length); i += ORPHAN_QUERY_CHUNK) {
		const assetChunk = ids.slice(i, i + ORPHAN_QUERY_CHUNK)
		const uploadChunk = uploadIds.slice(i, i + ORPHAN_QUERY_CHUNK)
		const or: Where[] = [
			...(assetChunk.length > 0
				? [{ assetId: { in: assetChunk } }, { replacedAssetId: { in: assetChunk } }]
				: []),
			...(uploadChunk.length > 0 ? [{ uploadId: { in: uploadChunk } }] : []),
		]
		// Any provider: an id another provider's document holds is never deleted.
		const { docs } = await req.payload.find({
			collection: untyped(service.collectionSlug),
			depth: 0,
			overrideAccess: true,
			pagination: false,
			req,
			select: untyped({ assetId: true, replacedAssetId: true, uploadId: true }),
			where: { or },
		})
		const found: VideoDoc[] = docs
		for (const id of found.flatMap((doc) => [doc.assetId, doc.replacedAssetId, doc.uploadId])) {
			if (filled(id)) {
				referenced.add(id)
			}
		}
	}
	return referenced
}

const uploadIdsOf = (asset: NeutralAsset): string[] =>
	filled(asset.uploadId) ? [asset.uploadId] : []

/**
 * @description Lists a provider's videos no document references, older than `cutoff`. Everything is
 * listed before anything is deleted: deleting while paging would shift page-numbered lists (Bunny).
 */
const listUnreferenced = async (
	service: VideoService,
	provider: VideoProvider,
	scan: { creator: string | undefined; cutoff: number; result: CleanupOrphansResult },
	req: PayloadRequest,
): Promise<Found> => {
	const { creator, cutoff, result } = scan
	const found: Found = new Map()
	if (!provider.listAssets) {
		return found
	}
	let cursor: string | undefined
	for (;;) {
		const page = await provider.listAssets({ creator, cursor })
		result.scanned += page.assets.length
		const referenced = await referencedIds(
			service,
			page.assets.map((a) => a.assetId),
			page.assets.flatMap((a) => uploadIdsOf(a)),
			req,
		)
		const unreferenced = page.assets.filter(
			(asset) =>
				!referenced.has(asset.assetId) &&
				!(filled(asset.uploadId) && referenced.has(asset.uploadId)),
		)
		for (const asset of unreferenced) {
			const created = filled(asset.createdAt) ? Date.parse(asset.createdAt) : Number.NaN
			if (created <= cutoff) {
				found.set(asset.assetId, { asset, reason: 'unreferenced' })
			} else {
				result.recent += 1
			}
		}
		if (!filled(page.next) || page.next === cursor) {
			return found
		}
		cursor = page.next
	}
}

/** @description A recorded asset as it is now: `null` when it's gone, an error stub when unknown. */
const currentAsset = async (
	provider: VideoProvider,
	assetId: string,
): Promise<NeutralAsset | null> => {
	try {
		return await provider.getAsset({ assetId })
	} catch {
		return { assetId, readyToStream: false, status: 'error' }
	}
}

/**
 * @description Adds a provider's failed deletes (the plugin's own videos, so whatever their age or
 * creator) to `found`. Resolves their KV keys by asset id; entries already handled are forgotten.
 */
const addFailedDeletes = async (
	service: VideoService,
	provider: VideoProvider,
	scan: { dryRun: boolean; failedKeys: string[]; found: Found },
	req: PayloadRequest,
): Promise<{
	forget: (key: string | undefined) => Promise<void>
	recorded: Map<string, string>
}> => {
	const { dryRun, failedKeys, found } = scan
	const kv = req.payload.kv
	const recorded = new Map<string, string>()
	for (const key of failedKeys) {
		const entry = await kv.get<FailedDelete>(key).catch(() => null)
		if (entry?.provider === provider.id && filled(entry.assetId)) {
			recorded.set(entry.assetId, key)
		}
	}
	const forget = async (key: string | undefined) => {
		if (filled(key) && !dryRun) {
			await kv.delete(key).catch(ignore)
		}
	}
	const pending = [...recorded.keys()].filter((id) => !found.has(id))
	const stillReferenced = await referencedIds(service, pending, [], req)
	for (const [assetId, key] of recorded) {
		const listed = found.get(assetId)
		if (listed) {
			listed.reason = 'failedDelete'
		} else if (stillReferenced.has(assetId)) {
			await forget(key)
		} else {
			const asset = await currentAsset(provider, assetId)
			if (asset) {
				found.set(assetId, { asset, reason: 'failedDelete' })
			} else {
				await forget(key)
			}
		}
	}
	return { forget, recorded }
}

const toOrphan = (
	provider: VideoProvider,
	// `status` is required, but custom providers may leave it out.
	asset: Omit<NeutralAsset, 'status'> & { status?: VideoStatus },
	reason: OrphanVideo['reason'],
): OrphanVideo => {
	const { status } = asset
	return {
		assetId: asset.assetId,
		createdAt: asset.createdAt ?? null,
		creator: asset.creator ?? null,
		deleted: false,
		duration: asset.duration ?? null,
		provider: provider.id,
		reason,
		size: asset.size ?? null,
		status: status ?? null,
		title: asset.title ?? null,
	}
}

type Cleanup = Awaited<ReturnType<typeof addFailedDeletes>> & {
	dryRun: boolean
	found: Found
	result: CleanupOrphansResult
}

/**
 * @description Deletes one orphan, unless a document was created for it meanwhile (e.g.
 * `adoptExisting()`).
 */
const deleteOrphan = async (
	service: VideoService,
	provider: VideoProvider,
	orphan: { asset: NeutralAsset; entry: OrphanVideo },
	scan: Cleanup,
	req: PayloadRequest,
): Promise<void> => {
	const { asset, entry } = orphan
	const { forget, recorded, result } = scan
	const referenced = await referencedIds(service, [asset.assetId], uploadIdsOf(asset), req)
	if (referenced.size > 0) {
		result.orphans.pop()
		return
	}
	try {
		await provider.deleteAsset({ assetId: asset.assetId })
		entry.deleted = true
		result.deleted += 1
		await forget(recorded.get(asset.assetId))
	} catch (error) {
		entry.deleteError = errorMessage(error)
		result.failed += 1
		req.payload.logger.warn({
			error,
			msg: `[${PKG}] could not delete orphaned ${provider.label} video ${asset.assetId}`,
		})
	}
}

/** @description Deletes (or with `dryRun`, reports) a provider's orphans in `found`. */
const deleteOrphans = async (
	service: VideoService,
	provider: VideoProvider,
	scan: Cleanup,
	req: PayloadRequest,
): Promise<void> => {
	for (const { asset, reason } of scan.found.values()) {
		const entry = toOrphan(provider, asset, reason)
		scan.result.orphans.push(entry)
		if (!scan.dryRun) {
			await deleteOrphan(service, provider, { asset, entry }, scan, req)
		}
	}
}

export const cleanupOrphans = async (
	service: VideoService,
	args: CleanupOrphansArgs,
	resolveReq: ResolveReq,
): Promise<CleanupOrphansResult> => {
	const {
		creator: creatorArg,
		dryRun = true,
		olderThanDays = service.options.orphans.olderThanDays,
		provider: providerId,
	} = args
	if (!(Number.isFinite(olderThanDays) && olderThanDays >= 0)) {
		throw httpError(400, 'olderThanDays must be a number of days (0 or more)')
	}
	const req = await resolveReq(args.req)
	const creator =
		creatorArg === null ? undefined : (creatorArg ?? (await service.orphanCreator(req)))
	let providers = service.providers.all
	if (filled(providerId)) {
		const one = service.provider(providerId)
		service.providers.require(one, 'listing videos', typeof one.listAssets === 'function')
		providers = [one]
	}
	const cutoff = Date.now() - olderThanDays * DAY_MS
	const kvKeys = await req.payload.kv.keys().catch((): string[] => [])
	const failedKeys = kvKeys.filter((k) => k.startsWith(FAILED_DELETE_KV_PREFIX))
	const result: CleanupOrphansResult = {
		creator: creator ?? null,
		deleted: 0,
		dryRun,
		failed: 0,
		olderThanDays,
		orphans: [],
		providers: providers.map((p) => p.id),
		recent: 0,
		scanned: 0,
	}
	for (const provider of providers) {
		const found = await listUnreferenced(service, provider, { creator, cutoff, result }, req)
		const failed = await addFailedDeletes(service, provider, { dryRun, failedKeys, found }, req)
		await deleteOrphans(service, provider, { ...failed, dryRun, found, result }, req)
	}
	return result
}
