import type { PayloadRequest } from 'payload'

import type { VideoProvider } from '../core/provider.js'
import type { VideoService } from '../service.js'
import { createLocalRequest } from '../utils/localReq.js'
import { errorMessage, PKG } from './shared.js'

/**
 * @description KV key prefix of provider videos whose delete failed, for the next
 * `cleanupOrphans()` run.
 */
export const FAILED_DELETE_KV_PREFIX = `${PKG}:failed-delete:`
export interface FailedDelete {
	assetId: string
	at: string
	error: string
	provider: string
}

export const recordFailedDelete = async (
	provider: VideoProvider,
	assetId: string,
	err: unknown,
	req: PayloadRequest,
): Promise<void> => {
	try {
		const entry: FailedDelete = {
			assetId,
			at: new Date().toISOString(),
			error: errorMessage(err),
			provider: provider.id,
		}
		await req.payload.kv.set(`${FAILED_DELETE_KV_PREFIX}${provider.id}:${assetId}`, entry)
	} catch (error) {
		req.payload.logger.warn({
			err: error,
			msg: `[${PKG}] could not record the failed delete of ${provider.label} video ${assetId}`,
		})
	}
}

export const orphanCreator = async (
	service: VideoService,
	resolveReq: () => Promise<PayloadRequest>,
): Promise<string | undefined> => {
	const configured = service.options.orphans.creator
	if (configured !== undefined) {
		return configured === false || configured === '' ? undefined : configured
	}
	const { upload } = service.options
	if (!upload.creator) {
		return undefined
	}
	try {
		const req = await resolveReq()
		const value = upload.creator(await createLocalRequest(req.payload))
		return typeof value === 'string' && value !== '' ? value.slice(0, 64) : undefined
	} catch {
		return undefined
	}
}
