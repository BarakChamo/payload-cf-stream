import type { PayloadRequest } from 'payload'

import type { NeutralAsset, ProviderRef, VideoProvider } from '../core/provider.js'
import type {
	AdoptExistingResult,
	CleanupOrphansResult,
	SyncPendingResult,
	VideoDoc,
	WebhookStatus,
} from '../types.js'
import { orphanCreator, recordFailedDelete } from './failedDeletes.js'
import { cleanupOrphans } from './orphans.js'
import { ServiceUploads } from './serviceUploads.js'
import { pushSettings } from './settings.js'
import { httpError } from './shared.js'
import { adoptExisting, applyAsset, fetchAsset, hasVideo, syncPending } from './sync.js'
import type { AdoptExistingArgs, CleanupOrphansArgs, SyncPendingArgs } from './types.js'
import { handleWebhook, webhookStatus } from './webhooks.js'

export abstract class ServiceSync extends ServiceUploads {
	// Sync

	/** @description Applies a provider asset (from the API or a webhook) to its document. */
	public async applyAsset(
		providerOrId: string | VideoProvider,
		asset: NeutralAsset,
		req: PayloadRequest,
		doc?: null | VideoDoc,
		ref: ProviderRef = {},
	): Promise<null | VideoDoc> {
		const provider = typeof providerOrId === 'string' ? this.provider(providerOrId) : providerOrId
		return applyAsset(this.self, provider, asset, { doc, ref, req })
	}

	/** @description Re-fetches a video from its provider and updates its document. */
	public async sync(id: number | string, reqArg?: PayloadRequest): Promise<VideoDoc> {
		const req = await this.resolveReq(reqArg)
		const doc = await this.findDoc(id, req)
		if (!hasVideo(doc)) {
			return doc
		}
		const provider = this.providerFor(doc)
		const asset = await fetchAsset(this.self, provider, doc, req)
		if (asset === null) {
			throw httpError(404, `The video no longer exists on ${provider.label}`)
		}
		if (!asset) {
			return this.findDoc(id, req)
		}
		return (await this.applyAsset(provider, asset, req, doc)) ?? doc
	}

	/**
	 * @description Refreshes documents whose video is still processing (not `ready`/`error`), oldest update first.
	 * Lets documents settle without webhooks. Videos that no longer exist at their provider (e.g. an
	 * upload URL that expired unused) are marked as `error` with code `notFound`.
	 */
	public async syncPending({
		limit = 50,
		req,
		where,
	}: SyncPendingArgs = {}): Promise<SyncPendingResult> {
		return syncPending(this.self, { limit, where }, await this.resolveReq(req))
	}

	/**
	 * @description Creates documents for assets that already exist at a provider but aren't tracked yet (e.g. when
	 * adopting an existing account). Existing documents are left untouched.
	 */
	public async adoptExisting(args: AdoptExistingArgs = {}): Promise<AdoptExistingResult> {
		return adoptExisting(this.self, args, await this.resolveReq(args.req))
	}

	// Orphan cleanup

	/**
	 * @description Remembers a provider video whose delete failed (Payload's KV store), so the next
	 * `cleanupOrphans()` run deletes it, instead of retrying inside the request that deleted its
	 * document.
	 */
	// oxlint-disable-next-line eslint/class-methods-use-this -- public API method; it needs no instance state
	public async recordFailedDelete(
		provider: VideoProvider,
		assetId: string,
		err: unknown,
		req: PayloadRequest,
	): Promise<void> {
		return recordFailedDelete(provider, assetId, err, req)
	}

	/**
	 * @description The default creator filter of `cleanupOrphans()`: `orphans.creator`, else what `upload.creator`
	 * returns for a request without a user (a constant creator for this site), else none.
	 */
	public async orphanCreator(req?: PayloadRequest): Promise<string | undefined> {
		return orphanCreator(this.self, async () => this.resolveReq(req))
	}

	/**
	 * @description Finds provider videos no document references (by asset id, `replacedAssetId` or,
	 * for Mux, upload id), and deletes them with `dryRun: false`. By default it only reports.
	 *
	 * - `creator`: only videos with this creator (default: `orphans.creator`, see `orphanCreator()`);
	 *   `null` considers every video.
	 * - `olderThanDays`: skip videos newer than this (default `orphans.olderThanDays`, 7), so uploads
	 *   in progress are kept.
	 * - `provider`: one provider (default: every provider that can list its videos).
	 *
	 * Videos whose delete failed when their document was deleted are included whatever their age or
	 * creator, and forgotten once deleted (or gone).
	 */
	public async cleanupOrphans(args: CleanupOrphansArgs = {}): Promise<CleanupOrphansResult> {
		return cleanupOrphans(this.self, args, async (req) => this.resolveReq(req))
	}

	/** @description Pushes editable settings from a document to its provider. */
	public async pushSettings(
		doc: VideoDoc,
		previousDoc?: VideoDoc,
		req?: PayloadRequest,
	): Promise<NeutralAsset | null> {
		return pushSettings(this.self, doc, previousDoc, req)
	}

	/** @description Handles a provider webhook: verifies it and applies its events. */
	public async handleWebhook(
		providerId: string,
		input: { headers: Headers; rawBody: string },
		req: PayloadRequest,
	): Promise<{ matched: boolean }> {
		return handleWebhook(this.self, this.seenWebhookEvents, { input, providerId }, req)
	}

	/**
	 * @description For each provider: whether it supports and has configured webhooks, the URL to
	 * register, how to set it up, and the latest delivery and rejection this server saw.
	 *
	 * @param baseUrl The site's public origin, e.g. `https://example.com`. Default: `serverURL` from
	 *   the config.
	 */
	public async webhookStatus(req?: PayloadRequest, baseUrl?: string): Promise<WebhookStatus[]> {
		return webhookStatus(this.self, await this.resolveReq(req), baseUrl)
	}
}
