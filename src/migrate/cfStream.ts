/**
 * @description Migration from `payload-cf-stream` (the Cloudflare-only predecessor of this plugin).
 *
 * Two ways to run it:
 *
 * - **Copy** (`from` ≠ `to`): keep the old collection readable with `cfStreamLegacyCollection()`,
 *   copy every document into the new `videos` collection, then remove the old collection. Documents
 *   get new ids; the result's `idMap` maps old ids to new ones so you can update relationships.
 * - **In place** (`from` = `to`): keep the old slug (`collection: { slug: 'cf-stream-videos' }`) and
 *   add `cfStreamLegacyFields()` with `collection.override` while migrating. Ids and relationships
 *   stay as they are. Remove the legacy fields afterwards.
 *
 * Both are idempotent: documents that were already migrated are skipped.
 */
import type { CollectionSlug, Field, Payload, PayloadRequest } from 'payload'

import { SERVICE_KEY, SKIP_SYNC_CONTEXT_KEY } from '../service.js'
import type { VideoDoc } from '../types.js'
import { dynamicCollectionData } from '../utils/dynamicCollection.js'
import { collectionConfig, isCollectionSlug, isNonEmptyString, isRecord } from '../utils/guards.js'
import { createLocalRequest } from '../utils/localReq.js'
import { CF_STREAM_LEGACY_SLUG } from './cfStreamLegacy.js'
import type { LegacyCfStreamDoc } from './cfStreamMapping.js'
import { mapCfStreamDoc, mapCfStreamFields } from './cfStreamMapping.js'

export {
	CF_STREAM_LEGACY_SLUG,
	cfStreamLegacyCollection,
	cfStreamLegacyFields,
} from './cfStreamLegacy.js'
export { mapCfStreamDoc, mapCfStreamFields } from './cfStreamMapping.js'
export type { LegacyCfStreamDoc } from './cfStreamMapping.js'

export interface MigrateFromCfStreamOptions {
	/** @description Documents read per query. Default 100. */
	batchSize?: number
	/** @description Count what would change without writing. */
	dryRun?: boolean
	/** @description The old collection. Default `cf-stream-videos`. */
	from?: string
	payload: Payload
	/** @description Provider id written on every document. Default `cloudflare`. */
	provider?: string
	req?: PayloadRequest
	/**
	 * @description The new collection. Default: the plugin's collection (`videos`). Same as `from` to
	 * migrate in place.
	 */
	to?: string
}

export interface MigrateFromCfStreamResult {
	dryRun: boolean
	/** @description Copy mode: old document id → new document id, for documents copied in this run. */
	idMap: Record<string, number | string>
	/** @description Documents migrated (or, in a dry run, that would be). */
	migrated: number
	mode: 'copy' | 'in-place'
	/** @description Documents already migrated, or with no video to migrate. */
	skipped: number
	/** @description Documents read. */
	total: number
}

const failure = (message: string): Error =>
	new Error(`[payload-video-streaming] migrateFromCfStream: ${message}`)

const hasField = (fields: Field[], name: string): boolean =>
	fields.some(
		(f) =>
			('name' in f && f.name === name) ||
			('fields' in f && Array.isArray(f.fields) && hasField(f.fields, name)),
	)

type MigratedDoc = LegacyCfStreamDoc & Partial<VideoDoc>

/** @description A stored document (every Payload document has an id). */
const isStoredDoc = (value: unknown): value is MigratedDoc =>
	isRecord(value) && (typeof value.id === 'string' || typeof value.id === 'number')

interface MigrationRun {
	context: Record<string, unknown>
	dryRun: boolean
	mode: MigrateFromCfStreamResult['mode']
	payload: Payload
	provider: string
	req: PayloadRequest
	result: MigrateFromCfStreamResult
	to: CollectionSlug
}

/** @description The plugin's collection slug, as the installed service registered it. */
const serviceCollectionSlug = (payload: Payload): string | undefined => {
	const custom: unknown = payload.config.custom
	const service = isRecord(custom) ? custom[SERVICE_KEY] : undefined
	const slug = isRecord(service) ? service.collectionSlug : undefined
	return typeof slug === 'string' ? slug : undefined
}

/** @description Checks both collections exist and have the expected fields; returns their slugs. */
const resolveCollections = (
	payload: Payload,
	from: string,
	to: string,
	mode: MigrateFromCfStreamResult['mode'],
): { from: CollectionSlug; to: CollectionSlug } => {
	if (!isCollectionSlug(payload, from)) {
		throw failure(
			mode === 'copy'
				? `collection "${from}" is not in your config. Add \`cfStreamLegacyCollection()\` to \`collections\` while migrating.`
				: `collection "${from}" is not in your config.`,
		)
	}
	if (!isCollectionSlug(payload, to)) {
		throw failure(`collection "${to}" is not in your config. Is videoPlugin() installed?`)
	}
	if (!hasField(collectionConfig(payload, from)?.fields ?? [], 'streamUID')) {
		throw failure(
			mode === 'in-place'
				? `"${from}" has no legacy fields. Add \`cfStreamLegacyFields()\` to it with \`collection.override\` while migrating.`
				: `"${from}" doesn't look like a payload-cf-stream collection (no \`streamUID\` field).`,
		)
	}
	if (!hasField(collectionConfig(payload, to)?.fields ?? [], 'assetId')) {
		throw failure(`"${to}" is not a payload-video-streaming collection (no \`assetId\` field).`)
	}
	return { from, to }
}

/** @description In place: writes the renamed fields on the same document. */
const migrateInPlace = async (
	run: MigrationRun,
	raw: MigratedDoc,
): Promise<'migrated' | 'skipped'> => {
	if (isNonEmptyString(raw.assetId)) {
		return 'skipped'
	}
	if (!run.dryRun) {
		await run.payload.update({
			id: raw.id,
			collection: run.to,
			context: run.context,
			data: dynamicCollectionData(mapCfStreamFields(raw, run.provider)),
			depth: 0,
			overrideAccess: true,
			req: run.req,
		})
	}
	return 'migrated'
}

/** @description Copy: creates the document in the new collection unless its asset is already there. */
const migrateCopy = async (
	run: MigrationRun,
	raw: MigratedDoc,
	streamUID: string,
): Promise<'migrated' | 'skipped'> => {
	const { totalDocs } = await run.payload.count({
		collection: run.to,
		overrideAccess: true,
		req: run.req,
		where: {
			and: [{ provider: { equals: run.provider } }, { assetId: { equals: streamUID } }],
		},
	})
	if (totalDocs > 0) {
		return 'skipped'
	}
	if (!run.dryRun) {
		const created = await run.payload.create({
			collection: run.to,
			context: run.context,
			data: dynamicCollectionData(mapCfStreamDoc(raw, run.provider)),
			depth: 0,
			overrideAccess: true,
			req: run.req,
		})
		run.result.idMap[String(raw.id)] = created.id
	}
	return 'migrated'
}

const migrateDoc = async (run: MigrationRun, raw: unknown): Promise<'migrated' | 'skipped'> => {
	if (!isStoredDoc(raw) || !isNonEmptyString(raw.streamUID)) {
		return 'skipped'
	}
	return run.mode === 'in-place' ? migrateInPlace(run, raw) : migrateCopy(run, raw, raw.streamUID)
}

/**
 * @description Migrates `payload-cf-stream` documents to the `payload-video-streaming` schema (see
 * the module docs for the copy and in-place modes). Never calls Cloudflare.
 */
export const migrateFromCfStream = async ({
	batchSize = 100,
	dryRun = false,
	from: fromArg = CF_STREAM_LEGACY_SLUG,
	payload,
	provider = 'cloudflare',
	req: reqArg,
	to: toArg,
}: MigrateFromCfStreamOptions): Promise<MigrateFromCfStreamResult> => {
	const toSlug = toArg ?? serviceCollectionSlug(payload) ?? 'videos'
	const mode = fromArg === toSlug ? 'in-place' : 'copy'
	const { from, to } = resolveCollections(payload, fromArg, toSlug, mode)
	const req = reqArg ?? (await createLocalRequest(payload))
	const run: MigrationRun = {
		context: { [SKIP_SYNC_CONTEXT_KEY]: true },
		dryRun,
		mode,
		payload,
		provider,
		req,
		result: { dryRun, idMap: {}, migrated: 0, mode, skipped: 0, total: 0 },
		to,
	}
	const { result } = run
	for (let page = 1; ; page += 1) {
		const batch = await payload.find({
			collection: from,
			depth: 0,
			limit: batchSize,
			overrideAccess: true,
			page,
			req,
			sort: 'id',
		})
		for (const raw of batch.docs) {
			result.total += 1
			const outcome = await migrateDoc(run, raw)
			result[outcome] += 1
		}
		if (!batch.hasNextPage) {
			return result
		}
	}
}
