/**
 * @description The optional feature objects of {@link BunnyStreamProvider}: captions (with the
 * transcriptions it is waiting for), stats and the webhook handler.
 */
import type { CaptionTrack, ProviderWebhook, VideoProvider } from '../../core/provider.js'
import type { ProviderStats } from '../../core/stats.js'
import type { BunnyStreamClient } from './client.js'
import { captionToNeutral } from './mapping.js'
import type { ResolvedBunnyStreamOptions } from './options.js'
import { requireGuid } from './providerShared.js'
import { bunnyStatsParams, statisticsToNeutral } from './stats.js'
import { isBunnyWebhookPayload, parseBunnyDate, verifyBunnyWebhook } from './webhook.js'

/**
 * @description How long a requested transcription is listed as `processing` before Bunny reports
 * the track.
 */
const PENDING_CAPTION_TTL_MS = 60 * 60 * 1000

/**
 * @description Transcriptions requested from this process, by video and language, until Bunny lists
 * the track.
 */
type PendingCaptions = Map<string, Map<string, number>>

const baseLanguage = (language: string): string => language.replace(/-auto$/iu, '')

/**
 * @description Adds the still-pending transcriptions to the listed tracks, forgetting finished or
 * stale ones.
 */
const withPending = (pending: PendingCaptions, guid: string, tracks: CaptionTrack[]): void => {
	const requests = pending.get(guid)
	if (!requests) {
		return
	}
	const now = Date.now()
	for (const [language, requestedAt] of requests) {
		const done = tracks.some((t) => baseLanguage(t.language) === language && t.generated === true)
		if (done || now - requestedAt > PENDING_CAPTION_TTL_MS) {
			requests.delete(language)
		} else {
			tracks.push({
				generated: true,
				label: `${language} (auto-generated)`,
				language: `${language}-auto`,
				status: 'processing',
			})
		}
	}
	if (requests.size === 0) {
		pending.delete(guid)
	}
}

/**
 * @description Starts AI transcription (Bunny auto-detects the spoken language). The track
 * appears as `<lang>-auto`.
 */
const generateCaption = async (
	client: BunnyStreamClient,
	pending: PendingCaptions,
	guid: string,
	language: string,
): Promise<CaptionTrack> => {
	const target = (baseLanguage(language).split('-')[0] ?? '').toLowerCase()
	if (!/^[a-z]{2}$/u.test(target)) {
		// A request error (HTTP 400), not a provider failure.
		throw Object.assign(
			new Error(
				`Bunny transcribes into ISO 639-1 languages (two letters, e.g. "en"), not "${language}"`,
			),
			{ status: 400 },
		)
	}
	await client.transcribe(guid, { targetLanguages: [target] })
	const requests = pending.get(guid) ?? new Map<string, number>()
	requests.set(target, Date.now())
	pending.set(guid, requests)
	return {
		generated: true,
		label: `${target} (auto-generated)`,
		language: `${target}-auto`,
		status: 'processing',
	}
}

export const buildCaptions = (
	client: BunnyStreamClient,
): NonNullable<VideoProvider['captions']> => {
	const pending: PendingCaptions = new Map()
	return {
		generate: async (ref, language) => generateCaption(client, pending, requireGuid(ref), language),
		list: async (ref) => {
			const guid = requireGuid(ref)
			const video = await client.getVideo(guid)
			const tracks = (video.captions ?? [])
				.map((caption) => captionToNeutral(caption))
				.filter((c): c is CaptionTrack => c !== null)
			withPending(pending, guid, tracks)
			return tracks
		},
		remove: async (ref, language) => {
			const guid = requireGuid(ref)
			pending.get(guid)?.delete(baseLanguage(language))
			await client.deleteCaption(guid, language)
		},
		upload: async (ref, language, vtt) => {
			await client.addCaption(requireGuid(ref), language, vtt)
			return { generated: false, label: language, language, status: 'ready' }
		},
	}
}

const noHeatmap = (): null => null

export const buildStats = (client: BunnyStreamClient): ProviderStats => ({
	library: async (query) =>
		statisticsToNeutral(await client.getStatistics(bunnyStatsParams(query)), query),
	video: async (ref, query) => {
		const guid = requireGuid(ref)
		// The heatmap is missing when the library has it off or there is too little data: no retention then.
		const [stats, heatmap] = await Promise.all([
			client.getStatistics({ ...bunnyStatsParams(query), videoGuid: guid }),
			client.getHeatmap(guid).catch(noHeatmap),
		])
		return statisticsToNeutral(stats, query, heatmap)
	},
})

/**
 * @description Verifies a notification and asks the core to re-fetch the video. Bunny's
 * notifications carry only a status code, so the current state is read from the API: that is
 * robust to retries and to events arriving out of order. Duplicates are dropped by `EventId`;
 * very old events are rejected. `options` is read on every call (the secret can be rotated).
 */
export const buildWebhook = (options: ResolvedBunnyStreamOptions): ProviderWebhook => ({
	handle: async ({ headers, rawBody }) => {
		const verification = verifyBunnyWebhook({
			headers,
			rawBody,
			secret: options.webhook.secret ?? '',
		})
		if (!verification.ok) {
			return { ok: false, reason: `invalid signature (${verification.reason})`, status: 401 }
		}
		let payload: unknown
		try {
			payload = JSON.parse(rawBody)
		} catch {
			return { ok: false, reason: 'Invalid JSON body', status: 400 }
		}
		if (!isBunnyWebhookPayload(payload)) {
			return { ok: false, reason: 'Webhook payload has no VideoGuid/Status', status: 400 }
		}
		const event = payload
		if (event.IsLiveStreamWebhook === true || String(event.VideoLibraryId) !== options.libraryId) {
			return { events: [], ok: true }
		}
		const tolerance = options.webhook.toleranceSeconds
		const at = parseBunnyDate(event.Timestamp)
		if (tolerance > 0 && at !== null && Date.now() - at > tolerance * 1000) {
			return { ok: false, reason: 'stale notification', status: 400 }
		}
		// Provider JSON: the id may arrive as a number.
		const rawEventId: unknown = event.EventId
		const eventId =
			(typeof rawEventId === 'string' && rawEventId !== '') ||
			(typeof rawEventId === 'number' && rawEventId !== 0 && !Number.isNaN(rawEventId))
				? String(rawEventId)
				: undefined
		return {
			events: [
				{ ...(eventId === undefined ? {} : { eventId }), ref: { assetId: event.VideoGuid } },
			],
			ok: true,
		}
	},
})
