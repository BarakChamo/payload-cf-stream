'use client'

import type { AudioTrack, CaptionTrack, Downloads, DownloadType } from '../core/provider.js'
import type { StatsOptions, VideoStatsResult } from '../core/stats.js'
import type { CreateUploadResult, VideoDoc, VideoPlayback, WebhookStatus } from '../types.js'

/** @description Error from the plugin's REST endpoints, with the HTTP status. */
export class VideoApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message)
	}
}

/**
 * @description Reads in flight, shared by every client instance: components that load the same data
 * at once make one request.
 */
const inflight = new Map<string, Promise<unknown>>()

/** @description Query string of a stats request (empty values left out). */
const statsQuery = (options: Record<string, boolean | string | undefined>): string => {
	const params = new URLSearchParams()
	for (const [key, value] of Object.entries(options)) {
		if (value !== undefined && value !== '' && value !== false) {
			params.set(key, String(value))
		}
	}
	const query = params.toString()
	return query ? `?${query}` : ''
}

/** @description Minimal typed client for the plugin's REST endpoints, used by the admin components. */
export const createPluginApi = (apiBase: string, collectionSlug: string) => {
	const base = `${apiBase.replace(/\/+$/, '')}/${collectionSlug}`

	const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
		const res = await fetch(`${base}${path}`, {
			credentials: 'include',
			...init,
			headers: {
				...(init.body && typeof init.body === 'string'
					? { 'Content-Type': 'application/json' }
					: {}),
				...init.headers,
			},
		})
		const text = await res.text()
		const json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
		if (!res.ok) {
			const message =
				(json.errors as { message?: string }[] | undefined)?.[0]?.message ??
				`Request failed (HTTP ${res.status})`
			throw new VideoApiError(message, res.status)
		}
		return json as T
	}

	/** @description A GET shared with identical requests already in flight. */
	const read = async <T>(path: string): Promise<T> => {
		const key = `${base}${path}`
		const pending = inflight.get(key)
		if (pending) {
			return pending as Promise<T>
		}
		const request = call<T>(path).finally(() => inflight.delete(key))
		inflight.set(key, request)
		return request
	}

	interface AudioResult {
		audioTrack: AudioTrack
		audioTracks: AudioTrack[]
	}
	const track = (id: number | string, trackId: string) =>
		`/${id}/audio-tracks/${encodeURIComponent(trackId)}`

	return {
		/**
		 * @description Adds an audio track from a public `url`, or from a `source` file (id) of
		 * `audioTracks.sourceCollection`.
		 */
		addAudioTrack: async (
			id: number | string,
			body: { label: string; language?: string; source?: number | string; url?: string },
		) => call<AudioResult>(`/${id}/audio-tracks`, { body: JSON.stringify(body), method: 'POST' }),
		audioTracks: async (id: number | string) =>
			call<{ audioTracks: AudioTrack[] }>(`/${id}/audio-tracks`),
		deleteAudioTrack: async (id: number | string, trackId: string) =>
			call<{ audioTracks: AudioTrack[] }>(track(id, trackId), { method: 'DELETE' }),
		updateAudioTrack: async (
			id: number | string,
			trackId: string,
			patch: { default?: true; label?: string },
		) => call<AudioResult>(track(id, trackId), { body: JSON.stringify(patch), method: 'PATCH' }),
		/**
		 * @description Uploads a file to an upload collection (Payload's REST API), resolving the new
		 * document's id.
		 */
		uploadToCollection: async (collection: string, file: File): Promise<number | string> => {
			const form = new FormData()
			form.append('file', file, file.name)
			const res = await fetch(`${apiBase.replace(/\/+$/, '')}/${collection}`, {
				body: form,
				credentials: 'include',
				method: 'POST',
			})
			const json = (await res.json().catch(() => ({}))) as {
				doc?: { id: number | string }
				errors?: { message?: string }[]
			}
			if (!res.ok || !json.doc) {
				throw new VideoApiError(
					json.errors?.[0]?.message ?? `Upload failed (HTTP ${res.status})`,
					res.status,
				)
			}
			return json.doc.id
		},
		captions: async (id: number | string) => call<{ captions: CaptionTrack[] }>(`/${id}/captions`),
		createDownload: async (id: number | string, type: DownloadType) =>
			call<{ downloads: Downloads }>(`/${id}/downloads`, {
				body: JSON.stringify({ type }),
				method: 'POST',
			}),
		createUpload: async (body: {
			filename: string
			id?: number | string
			provider?: string
			size: number
			title?: string
			type?: string
			/** @description A watermark id, `null` for none; omitted: the default. */
			watermark?: null | number | string
		}) => call<CreateUploadResult>('/upload', { body: JSON.stringify(body), method: 'POST' }),
		deleteCaption: async (id: number | string, language: string) =>
			call<{ captions: CaptionTrack[] }>(`/${id}/captions/${encodeURIComponent(language)}`, {
				method: 'DELETE',
			}),
		deleteDownload: async (id: number | string, type: DownloadType) =>
			call<{ downloads: Downloads }>(`/${id}/downloads/${type}`, { method: 'DELETE' }),
		downloads: async (id: number | string) => call<{ downloads: Downloads }>(`/${id}/downloads`),
		/** @description Reads a video document (collection read access applies). */
		get: async (id: number | string) => call<VideoDoc>(`/${id}?depth=0`),
		generateCaption: async (id: number | string, language: string) =>
			call<{ captions: CaptionTrack[] }>(
				`/${id}/captions/${encodeURIComponent(language)}/generate`,
				{ method: 'POST' },
			),
		importFromUrl: async (
			url: string,
			title?: string,
			provider?: string,
			watermark?: null | number | string,
		) =>
			call<{ doc: VideoDoc }>('/import', {
				body: JSON.stringify({ provider, title, url, watermark }),
				method: 'POST',
			}),
		playback: async (id: number | string) => read<VideoPlayback>(`/${id}/playback`),
		/**
		 * @description Generated thumbnails editors can choose as the poster (providers with
		 * `posterFrame: 'choices'`).
		 */
		posterChoices: async (id: number | string) =>
			read<{ choices: string[] }>(`/${id}/poster-choices`),
		/** @description A provider's library-wide viewing stats. */
		libraryStats: async (
			options: { provider?: string } & Omit<StatsOptions, 'from' | 'to'> & {
					from?: string
					to?: string
				} = {},
		) => read<VideoStatsResult>(`/stats/library${statsQuery(options)}`),
		/**
		 * @description A video's viewing stats (cached on the server; `refresh` asks the provider
		 * again).
		 */
		stats: async (
			id: number | string,
			options: Omit<StatsOptions, 'from' | 'to'> & { from?: string; to?: string } = {},
		) => read<VideoStatsResult>(`/${id}/stats${statsQuery(options)}`),
		sync: async (id: number | string) => call<{ doc: VideoDoc }>(`/${id}/sync`, { method: 'POST' }),
		webhookStatus: async () => read<{ providers: WebhookStatus[] }>('/webhooks/status'),
		/** @description The watermarks uploaders may choose, and the default's id (`watermarks` option). */
		watermarks: async () =>
			read<{
				default: null | number | string
				watermarks: { id: number | string; name: string }[]
			}>('/watermarks/options'),
		uploadCaption: async (id: number | string, language: string, file: File) => {
			const form = new FormData()
			form.append('file', file, file.name)
			return call<{ captions: CaptionTrack[] }>(`/${id}/captions/${encodeURIComponent(language)}`, {
				body: form,
				method: 'PUT',
			})
		},
	}
}

export type PluginApi = ReturnType<typeof createPluginApi>
