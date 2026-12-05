import { StreamUploadClient } from './clientUploads.js'
import { CloudflareStreamError } from './errors.js'
import type {
	CreateTokenRequest,
	ListVideosQuery,
	StreamSigningKey,
	StreamStorageUsage,
	StreamVideo,
	StreamWatermark,
	StreamWatermarkSettings,
} from './types.js'

/** @description Videos, signed URLs and watermark profiles of the Cloudflare Stream REST client. */
export class StreamVideoClient extends StreamUploadClient {
	// ---------------------------------------------------------------------------
	// Videos
	// ---------------------------------------------------------------------------

	public async listVideos(query: ListVideosQuery = {}): Promise<StreamVideo[]> {
		return this.request<StreamVideo[]>('', {
			query: {
				after: query.after,
				asc: query.asc,
				before: query.before,
				creator: query.creator,
				limit: query.limit,
				search: query.search,
				status: query.status,
			},
		})
	}

	public async storageUsage(creator?: string): Promise<StreamStorageUsage> {
		return this.request<StreamStorageUsage>('/storage-usage', { query: { creator } })
	}

	// ---------------------------------------------------------------------------
	// Signed URLs
	// ---------------------------------------------------------------------------

	/**
	 * @description Asks Cloudflare to mint a signed token (rate-limited – prefer self-signing at
	 * scale).
	 */
	public async createToken(uid: string, body: CreateTokenRequest = {}): Promise<string> {
		const result = await this.request<{ token: string }>(`/${encodeURIComponent(uid)}/token`, {
			json: body,
			method: 'POST',
		})
		return result.token
	}

	public async createSigningKey(): Promise<StreamSigningKey> {
		return this.request<StreamSigningKey>('/keys', { method: 'POST' })
	}

	public async listSigningKeys(): Promise<StreamSigningKey[]> {
		return this.request<StreamSigningKey[]>('/keys')
	}

	public async deleteSigningKey(id: string): Promise<void> {
		await this.request(`/keys/${encodeURIComponent(id)}`, { method: 'DELETE' })
	}

	// ---------------------------------------------------------------------------
	// Watermark profiles
	// ---------------------------------------------------------------------------

	/**
	 * @description Creates a watermark profile from an image URL Cloudflare downloads (PNG, up to 2
	 * MiB).
	 */
	public async createWatermark(
		url: string,
		settings: StreamWatermarkSettings = {},
	): Promise<StreamWatermark> {
		return this.request<StreamWatermark>('/watermarks', {
			json: { ...settings, url },
			method: 'POST',
		})
	}

	public async getWatermark(uid: string): Promise<StreamWatermark> {
		return this.request<StreamWatermark>(`/watermarks/${encodeURIComponent(uid)}`)
	}

	/**
	 * @description Deletes a watermark profile. Resolves `false` if it did not exist. Videos keep
	 * their watermark.
	 */
	public async deleteWatermark(uid: string): Promise<boolean> {
		try {
			await this.request(`/watermarks/${encodeURIComponent(uid)}`, { method: 'DELETE' })
			return true
		} catch (error) {
			if (error instanceof CloudflareStreamError && error.isNotFound) {
				return false
			}
			throw error
		}
	}
}
