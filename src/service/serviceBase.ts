import type { Payload, PayloadRequest } from 'payload'

import type { ProviderRef, VideoProvider } from '../core/provider.js'
import { ProviderRegistry } from '../core/registry.js'
import type { VideoService } from '../service.js'
import type { ResolvedVideoOptions, VideoDoc } from '../types.js'
import { createLocalRequest } from '../utils/localReq.js'
import { findDoc, findDocByAsset, updateDocSilently } from './docs.js'
import type { DocData } from './shared.js'
import { PKG } from './shared.js'

/** @description Shared state and lookups of the server-side API (see `VideoService`). */
export abstract class ServiceBase {
	public readonly options: ResolvedVideoOptions
	public readonly providers: ProviderRegistry
	protected payload?: Payload
	protected readonly seenWebhookEvents = new Map<string, Set<string>>()

	/**
	 * @description The final `VideoService`, for the body modules in `./service/*` that take the
	 * whole service.
	 */
	protected abstract get self(): VideoService

	public constructor(options: ResolvedVideoOptions) {
		this.options = options
		this.providers = new ProviderRegistry(options.providers, options.defaultProvider)
	}

	public get collectionSlug(): string {
		return this.options.collectionSlug
	}

	/** @description Called on init so server-API calls can omit `req`. */
	public attach(payload: Payload): void {
		this.payload = payload
	}

	/** @description A configured provider by id (default: `defaultProvider`). */
	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- public API: callers name the provider class they configured
	public provider<T extends VideoProvider = VideoProvider>(id?: null | string): T {
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see above: an unchecked downcast by design
		return this.providers.get(id) as T
	}

	/** @description The provider that stores a document's video. */
	public providerFor(doc: Pick<VideoDoc, 'provider'>): VideoProvider {
		return this.providers.get(doc.provider)
	}

	protected async resolveReq(req?: PayloadRequest): Promise<PayloadRequest> {
		if (req) {
			return req
		}
		if (!this.payload) {
			throw new Error(`[${PKG}] Payload is not initialised yet – pass \`req\` explicitly`)
		}
		return createLocalRequest(this.payload)
	}

	// Documents

	public async findDoc(
		id: number | string,
		req: PayloadRequest,
		overrideAccess = true,
	): Promise<VideoDoc> {
		return findDoc(this.collectionSlug, id, req, overrideAccess)
	}

	/**
	 * @description Finds the document for a provider asset, by asset id or (for pending uploads)
	 * upload id.
	 */
	public async findDocByAsset(
		providerId: string,
		ref: ProviderRef,
		req: PayloadRequest,
	): Promise<null | VideoDoc> {
		return findDocByAsset(this.collectionSlug, providerId, ref, req)
	}

	/** @description Updates a doc without triggering a push back to the provider. */
	public async updateDocSilently(
		id: number | string,
		data: DocData,
		req: PayloadRequest,
	): Promise<VideoDoc> {
		return updateDocSilently(this.collectionSlug, id, data, req)
	}
}
