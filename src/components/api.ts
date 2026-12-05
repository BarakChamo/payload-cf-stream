'use client'

import type { AudioTrack, CaptionTrack, Downloads, DownloadType } from '../core/provider.js'
import type { StatsOptions, VideoStatsResult } from '../core/stats.js'
import type { CreateUploadResult, VideoDoc, VideoPlayback, WebhookStatus } from '../types.js'
import { isRecord } from './guards.js'

/** @description Error from the plugin's REST endpoints, with the HTTP status. */
export class VideoApiError extends Error {
	public readonly status: number

	public constructor(message: string, status: number) {
		super(message)
		this.name = 'VideoApiError'
		this.status = status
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

/** @description The first error message of a Payload REST error body (`{ errors: [{ message }] }`). */
const serverMessage = (body: unknown): string | undefined => {
	const errors: unknown = isRecord(body) ? body.errors : undefined
	if (!Array.isArray(errors)) {
		return undefined
	}
	const first: unknown = errors[0]
	return isRecord(first) && typeof first.message === 'string' ? first.message : undefined
}

/**
 * @description Types a response body as what the endpoint returns. The bodies are the plugin's own
 * endpoint contract and are not validated at runtime.
 */
const asResponse = async <T>(body: Promise<unknown>): Promise<T> =>
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the plugin's own REST contract, typed by each endpoint method
	body as Promise<T>

const trimBase = (apiBase: string): string => apiBase.replace(/\/+$/u, '')

const track = (id: number | string, trackId: string) =>
	`/${id}/audio-tracks/${encodeURIComponent(trackId)}`

interface AudioResult {
	audioTrack: AudioTrack
	audioTracks: AudioTrack[]
}

/** @description Minimal typed client for the plugin's REST endpoints, used by the admin components. */
export const createPluginApi = (apiBase: string, collectionSlug: string) => {
	const base = `${trimBase(apiBase)}/${collectionSlug}`

	const send = async (
		path: string,
		init: { headers?: Record<string, string> } & Omit<RequestInit, 'headers'>,
	): Promise<unknown> => {
		const res = await fetch(`${base}${path}`, {
			credentials: 'include',
			...init,
			headers: {
				...(typeof init.body === 'string' && init.body !== ''
					? { 'Content-Type': 'application/json' }
					: {}),
				...init.headers,
			},
		})
		const text = await res.text()
		const json: unknown = text ? JSON.parse(text) : {}
		if (!res.ok) {
			throw new VideoApiError(
				serverMessage(json) ?? `Request failed (HTTP ${res.status})`,
				res.status,
			)
		}
		return json
	}

	const call = async <T>(
		path: string,
		init: { headers?: Record<string, string> } & Omit<RequestInit, 'headers'> = {},
	): Promise<T> => asResponse<T>(send(path, init))

	/** @description A GET shared with identical requests already in flight. */
	const read = async <T>(path: string): Promise<T> => {
		const key = `${base}${path}`
		const pending = inflight.get(key)
		if (pending) {
			return asResponse<T>(pending)
		}
		const request = send(path, {}).finally(() => {
			inflight.delete(key)
		})
		inflight.set(key, request)
		return asResponse<T>(request)
	}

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
			const res = await fetch(`${trimBase(apiBase)}/${collection}`, {
				body: form,
				credentials: 'include',
				method: 'POST',
			})
			const json: unknown = await res.json().catch(() => ({}))
			const id = isRecord(json) && isRecord(json.doc) ? json.doc.id : undefined
			if (!res.ok || (typeof id !== 'number' && typeof id !== 'string')) {
				throw new VideoApiError(
					serverMessage(json) ?? `Upload failed (HTTP ${res.status})`,
					res.status,
				)
			}
			return id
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
