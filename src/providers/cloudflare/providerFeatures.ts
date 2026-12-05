/**
 * @description The optional feature objects of {@link CloudflareStreamProvider} (captions, audio
 * tracks, downloads, watermarks, stats and the webhook handler), built from its client and options.
 */
import type { Downloads, ProviderRef, ProviderWebhook, VideoProvider } from '../../core/provider.js'
import type { ProviderStats } from '../../core/stats.js'
import { isRecord } from '../guards.js'
import { StreamAnalytics } from './analytics.js'
import type { StreamClient } from './client.js'
import { CloudflareStreamError } from './errors.js'
import {
	audioTrackToNeutral,
	captionToNeutral,
	downloadsToNeutral,
	videoToAsset,
	watermarkSettings,
} from './mapping.js'
import type { ResolvedCloudflareStreamOptions } from './options.js'
import type { StreamDownloads, StreamVideo } from './types.js'
import { CLOUDFLARE_GENERATED_CAPTION_LANGUAGES } from './types.js'
import { verifyWebhookSignature, WEBHOOK_SIGNATURE_HEADER } from './webhook.js'

export const requireAssetId = (ref: ProviderRef): string => {
	if (ref.assetId === undefined || ref.assetId === null || ref.assetId === '') {
		throw new Error('[payload-video-streaming] cloudflare: this video has no Cloudflare uid')
	}
	return ref.assetId
}

/**
 * @description A webhook body is a Cloudflare video object (provider JSON): checked for its `uid`,
 * the rest is read defensively by `videoToAsset`.
 */
const isVideoPayload = (value: unknown): value is StreamVideo =>
	isRecord(value) && typeof value.uid === 'string'

const isGeneratedCaptionLanguage = (language: string): boolean =>
	CLOUDFLARE_GENERATED_CAPTION_LANGUAGES.some((supported) => supported === language)

export const buildCaptions = (client: StreamClient): NonNullable<VideoProvider['captions']> => ({
	generate: async (ref, language) => {
		if (!isGeneratedCaptionLanguage(language)) {
			throw new CloudflareStreamError(
				`Cloudflare generates captions in ${CLOUDFLARE_GENERATED_CAPTION_LANGUAGES.join(', ')} (got "${language}")`,
				400,
			)
		}
		return captionToNeutral(await client.generateCaption(requireAssetId(ref), language))
	},
	list: async (ref) => {
		const captions = await client.listCaptions(requireAssetId(ref))
		return captions.map((caption) => captionToNeutral(caption))
	},
	remove: async (ref, language) => client.deleteCaption(requireAssetId(ref), language),
	upload: async (ref, language, vtt) =>
		captionToNeutral(await client.uploadCaption(requireAssetId(ref), language, vtt)),
})

export const buildAudioTracks = (
	client: StreamClient,
): NonNullable<VideoProvider['audioTracks']> => ({
	add: async (ref, { label, url }) =>
		audioTrackToNeutral(await client.copyAudioTrack(requireAssetId(ref), { label, url })),
	list: async (ref) => {
		const tracks = await client.listAudioTracks(requireAssetId(ref))
		return tracks.map((track) => audioTrackToNeutral(track))
	},
	remove: async (ref, id) => client.deleteAudioTrack(requireAssetId(ref), id),
	update: async (ref, id, patch) =>
		audioTrackToNeutral(await client.updateAudioTrack(requireAssetId(ref), id, patch)),
})

const noDownloads = (): StreamDownloads => ({})

/**
 * @description The full download state; `created` (a POST response, which only has the new type)
 * is merged in.
 */
const listDownloads = async (
	client: StreamClient,
	ref: ProviderRef,
	created?: Downloads,
): Promise<Downloads> => {
	const uid = requireAssetId(ref)
	if (created) {
		const current = await client.getDownloads(uid).catch(noDownloads)
		return { ...downloadsToNeutral(current), ...created }
	}
	return downloadsToNeutral(await client.getDownloads(uid))
}

export const buildDownloads = (client: StreamClient): NonNullable<VideoProvider['downloads']> => ({
	create: async (ref, type) => {
		const created = await client.createDownload(requireAssetId(ref), type)
		return listDownloads(client, ref, downloadsToNeutral(created))
	},
	list: async (ref) => listDownloads(client, ref),
	remove: async (ref, type) => client.deleteDownload(requireAssetId(ref), type),
})

export const buildWatermarks = (
	client: StreamClient,
): NonNullable<VideoProvider['watermarks']> => ({
	createProfile: async (spec) => {
		const watermark = await client.createWatermark(spec.imageUrl, watermarkSettings(spec))
		return watermark.uid
	},
	deleteProfile: async (id) => {
		await client.deleteWatermark(id)
	},
})

export const buildStats = (
	options: ResolvedCloudflareStreamOptions,
	client: StreamClient,
): ProviderStats => {
	const analytics = new StreamAnalytics({
		accountId: options.accountId,
		fetch: options.fetch,
		token: options.analyticsToken ?? options.apiToken,
		// The GraphQL endpoint lives next to the REST API: https://api.cloudflare.com/client/v4/graphql.
		url: `${client.apiBaseUrl}/graphql`,
	})
	return {
		library: async (query) => analytics.stats(query),
		video: async (ref, query) => analytics.stats(query, ref.assetId),
	}
}

/**
 * @description The webhook handler. `options` is read on every call, so the secret can be rotated
 * at runtime; `onVideo` sees every verified video payload.
 */
export const buildWebhook = (
	options: ResolvedCloudflareStreamOptions,
	onVideo: (video: StreamVideo) => void,
): ProviderWebhook => ({
	handle: async ({ headers, rawBody }) => {
		const verification = verifyWebhookSignature({
			header: headers.get(WEBHOOK_SIGNATURE_HEADER),
			rawBody,
			secret: options.webhook.secret ?? '',
			toleranceSeconds: options.webhook.toleranceSeconds,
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
		if (!isVideoPayload(payload)) {
			return { ok: false, reason: 'Webhook payload has no uid', status: 400 }
		}
		onVideo(payload)
		return {
			events: [{ asset: videoToAsset(payload), ref: { assetId: payload.uid } }],
			ok: true,
		}
	},
})
