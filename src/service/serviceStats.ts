import type { PayloadRequest } from 'payload'

import type { VideoProvider } from '../core/provider.js'
import type { StatsOptions, VideoStatsResult } from '../core/stats.js'
import type { VideoAccess, VideoDoc } from '../types.js'
import { ServiceMedia } from './serviceMedia.js'
import { filled, httpError } from './shared.js'
import { libraryStats, statsEnabled, videoStats } from './stats.js'
import type { LibraryStatsOptions } from './types.js'

export abstract class ServiceStats extends ServiceMedia {
	// Access helpers

	/**
	 * @description Viewing stats of a video, from its provider: a named range (`7d`, `30d`, `90d`;
	 * default `30d`) or `from`/`to`, by day or hour. Results are cached for `stats.cacheSeconds`.
	 * Metrics the provider doesn't report are absent, and `definitions` says what the numbers mean.
	 */
	public async stats(
		docOrId: number | string | VideoDoc,
		options: StatsOptions = {},
		reqArg?: PayloadRequest,
	): Promise<VideoStatsResult> {
		const req = await this.resolveReq(reqArg)
		const doc = typeof docOrId === 'object' ? docOrId : await this.findDoc(docOrId, req)
		const { assetId, playbackId } = doc
		if (!filled(assetId)) {
			throw httpError(409, 'This video has not been uploaded yet')
		}
		const provider = this.providerFor(doc)
		return videoStats(this.self, { assetId, options, provider, ref: { assetId, playbackId } }, req)
	}

	/**
	 * @description Whether a provider serves viewing stats: it reports them, and the plugin options
	 * don't turn them off.
	 */
	public statsEnabled(provider: VideoProvider): boolean {
		return statsEnabled(this.self, provider)
	}

	/**
	 * @description Library-wide viewing stats of a provider (default: the default provider). See
	 * `stats()`.
	 */
	public async libraryStats(
		options: LibraryStatsOptions = {},
		req?: PayloadRequest,
	): Promise<VideoStatsResult> {
		return libraryStats(this.self, options, await this.resolveReq(req))
	}

	// oxlint-disable-next-line eslint/class-methods-use-this -- public API method; it needs no instance state
	public async checkExtraAccess(
		fn: undefined | VideoAccess,
		req: PayloadRequest,
		doc?: VideoDoc,
	): Promise<boolean> {
		if (!fn) {
			return true
		}
		// User code: typed as a boolean, but any truthy value allows.
		const allowed: unknown = await fn({ doc, req })
		return Boolean(allowed)
	}
}
