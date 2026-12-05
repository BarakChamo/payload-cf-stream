/** @description Shared fixtures of the orphans suites (orphans.test.ts, orphans-tasks.test.ts). */
import { SKIP_SYNC, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { asDoc } from './_helpers.js'

export const OLD = '2025-01-01T00:00:00.000Z'
export const FAILED_PREFIX = 'payload-video-streaming:failed-delete:'

/** @description The keys of the recorded failed deletes. */
export const failedRecords = async (ctx: TestContext): Promise<string[]> => {
	const keys = await ctx.payload.kv.keys()
	return keys.filter((k) => k.startsWith(FAILED_PREFIX))
}

/** @description Deletes every document, provider asset and failed-delete record. */
export const resetLibrary = async (ctx: TestContext): Promise<void> => {
	const { docs } = await ctx.payload.find({
		collection: SLUG,
		limit: 0,
		overrideAccess: true,
		pagination: false,
	})
	for (const doc of docs.map((d) => asDoc(d))) {
		await ctx.payload.delete({
			id: doc.id,
			collection: SLUG,
			context: SKIP_SYNC,
			overrideAccess: true,
		})
	}
	for (const id of ctx.fake.assetIds()) {
		ctx.fake.removeAsset(id)
	}
	for (const key of await failedRecords(ctx)) {
		await ctx.payload.kv.delete(key)
	}
}
