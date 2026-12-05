import { StreamVideoClient } from './clientVideos.js'
import { CloudflareStreamError } from './errors.js'
import type {
	StreamAudioTrack,
	StreamCaption,
	StreamDownloads,
	StreamDownloadType,
	StreamWebhook,
} from './types.js'

export {
	BASIC_UPLOAD_MAX_BYTES,
	DEFAULT_API_BASE_URL,
	UPLOAD_MAX_DURATION_SECONDS,
} from './clientBase.js'
export type { StreamClientOptions } from './clientBase.js'
export { hasCustomMeta } from './clientUploads.js'
export type { UploadFileOptions } from './clientUploads.js'
export { CloudflareStreamError } from './errors.js'

/**
 * @description Minimal, dependency-free client for the Cloudflare Stream REST API. The transport,
 * uploads and video endpoints live in the classes it extends (`clientBase.ts`, `clientUploads.ts`,
 * `clientVideos.ts`).
 */
export class StreamClient extends StreamVideoClient {
	// ---------------------------------------------------------------------------
	// Captions
	// ---------------------------------------------------------------------------

	public async listCaptions(uid: string): Promise<StreamCaption[]> {
		return this.request<StreamCaption[]>(`/${encodeURIComponent(uid)}/captions`)
	}

	public async uploadCaption(
		uid: string,
		language: string,
		vtt: Blob | string,
		filename = `${language}.vtt`,
	): Promise<StreamCaption> {
		const form = new FormData()
		const blob = typeof vtt === 'string' ? new Blob([vtt], { type: 'text/vtt' }) : vtt
		form.append('file', blob, filename)
		return this.request<StreamCaption>(
			`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}`,
			{
				body: form,
				method: 'PUT',
			},
		)
	}

	public async generateCaption(uid: string, language: string): Promise<StreamCaption> {
		return this.request<StreamCaption>(
			`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}/generate`,
			{ method: 'POST' },
		)
	}

	public async getCaptionVtt(uid: string, language: string): Promise<string> {
		return this.request<string>(
			`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}/vtt`,
		)
	}

	public async deleteCaption(uid: string, language: string): Promise<void> {
		await this.request(`/${encodeURIComponent(uid)}/captions/${encodeURIComponent(language)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Additional audio tracks
	// ---------------------------------------------------------------------------

	public async listAudioTracks(uid: string): Promise<StreamAudioTrack[]> {
		const result = await this.request<undefined | { audio?: StreamAudioTrack[] }>(
			`/${encodeURIComponent(uid)}/audio`,
		)
		return result?.audio ?? []
	}

	/**
	 * @description Adds a track Cloudflare downloads from `url` (the origin must answer HEAD and
	 * range requests).
	 */
	public async copyAudioTrack(
		uid: string,
		body: { label: string; url: string },
	): Promise<StreamAudioTrack> {
		return this.request<StreamAudioTrack>(`/${encodeURIComponent(uid)}/audio/copy`, {
			json: body,
			method: 'POST',
		})
	}

	/** @description Renames a track or makes it the default (which unsets the others). */
	public async updateAudioTrack(
		uid: string,
		audioUid: string,
		body: { default?: boolean; label?: string },
	): Promise<StreamAudioTrack> {
		return this.request<StreamAudioTrack>(
			`/${encodeURIComponent(uid)}/audio/${encodeURIComponent(audioUid)}`,
			{ json: body, method: 'PATCH' },
		)
	}

	/** @description Cloudflare refuses to delete the default track. */
	public async deleteAudioTrack(uid: string, audioUid: string): Promise<void> {
		await this.request(`/${encodeURIComponent(uid)}/audio/${encodeURIComponent(audioUid)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Downloads
	// ---------------------------------------------------------------------------

	public async getDownloads(uid: string): Promise<StreamDownloads> {
		return this.request<StreamDownloads>(`/${encodeURIComponent(uid)}/downloads`)
	}

	public async createDownload(
		uid: string,
		type: StreamDownloadType = 'default',
	): Promise<StreamDownloads> {
		return this.request<StreamDownloads>(
			`/${encodeURIComponent(uid)}/downloads${type === 'audio' ? '/audio' : ''}`,
			{ method: 'POST' },
		)
	}

	public async deleteDownload(uid: string, type: StreamDownloadType = 'default'): Promise<void> {
		await this.request(`/${encodeURIComponent(uid)}/downloads/${type}`, { method: 'DELETE' })
	}

	// ---------------------------------------------------------------------------
	// Webhooks
	// ---------------------------------------------------------------------------

	public async setWebhook(notificationUrl: string): Promise<StreamWebhook> {
		return this.request<StreamWebhook>('/webhook', { json: { notificationUrl }, method: 'PUT' })
	}

	public async getWebhook(): Promise<null | StreamWebhook> {
		try {
			return await this.request<StreamWebhook>('/webhook')
		} catch (error) {
			if (error instanceof CloudflareStreamError && error.isNotFound) {
				return null
			}
			throw error
		}
	}

	public async deleteWebhook(): Promise<void> {
		await this.request('/webhook', { method: 'DELETE' })
	}
}
