/**
 * @description The optional feature objects of {@link MuxVideoProvider}: captions, audio tracks,
 * downloads (static renditions) and the webhook handler.
 */
import type {
	AudioTrack,
	CaptionTrack,
	CaptionUploadContext,
	Downloads,
	DownloadType,
	ProviderRef,
	ProviderWebhook,
	VideoProvider,
} from '../../core/provider.js'
import { isRecord, nonEmpty } from '../guards.js'
import type { MuxClient } from './client.js'
import {
	currentPlaybackId,
	findStaticRendition,
	isSignedAsset,
	MUX_DOWNLOAD_RESOLUTIONS,
	muxDownloadsToNeutral,
	muxTrackStatus,
	muxTracksToAudio,
	muxTracksToCaptions,
} from './mapping.js'
import type { ResolvedMuxVideoOptions } from './options.js'
import type { MuxContext } from './providerShared.js'
import {
	assertStaticRenditions,
	httpError,
	languageName,
	requireAssetId,
} from './providerShared.js'
import type { MuxAsset, MuxTrack, MuxWebhookEvent } from './types.js'
import { MUX_GENERATED_CAPTION_LANGUAGES } from './types.js'
import { muxStaticRenditionUrl } from './urls.js'
import { MUX_SIGNATURE_HEADER, muxEventRef, verifyMuxWebhookSignature } from './webhook.js'

const textTracks = (asset: MuxAsset, language: string): MuxTrack[] =>
	(asset.tracks ?? []).filter(
		(t) => t.type === 'text' && t.language_code === language && t.status !== 'deleted',
	)

const deleteTracks = async (
	client: MuxClient,
	assetId: string,
	tracks: MuxTrack[],
): Promise<void> => {
	for (const track of tracks) {
		await client.deleteTrack(assetId, track.id)
	}
}

/**
 * @description Adds a text track from a signed URL the plugin serves (Mux fetches captions by
 * URL). Replaces the language's existing track.
 */
const uploadCaption = async (
	client: MuxClient,
	ref: ProviderRef,
	language: string,
	context: CaptionUploadContext,
): Promise<CaptionTrack> => {
	const asset = await client.getAsset(requireAssetId(ref))
	const url = await context.publicUrl()
	await deleteTracks(client, asset.id, textTracks(asset, language))
	const track = await client.createTrack(asset.id, {
		closed_captions: false,
		language_code: language,
		name: languageName(language),
		text_type: 'subtitles',
		type: 'text',
		url,
	})
	return (
		muxTracksToCaptions([{ language_code: language, ...track, type: 'text' }])[0] ?? {
			language,
			status: 'processing',
		}
	)
}

const isGeneratedCaptionLanguage = (language: string): boolean =>
	MUX_GENERATED_CAPTION_LANGUAGES.some((supported) => supported === language)

const generateCaption = async (
	client: MuxClient,
	ref: ProviderRef,
	language: string,
): Promise<CaptionTrack> => {
	if (!isGeneratedCaptionLanguage(language)) {
		throw httpError(
			400,
			`Mux generates captions in ${MUX_GENERATED_CAPTION_LANGUAGES.join(', ')} (got "${language}")`,
		)
	}
	const asset = await client.getAsset(requireAssetId(ref))
	const audio = (asset.tracks ?? []).filter((t) => t.type === 'audio' && t.status !== 'deleted')
	const source = audio.find((t) => t.primary === true) ?? audio[0]
	if (!source) {
		throw httpError(400, 'Missing audio: the video has no audio track to generate captions from')
	}
	// Track names must be unique: generating again replaces the language's earlier generated track.
	const generated = textTracks(asset, language).filter(
		(t) => t.text_source?.startsWith('generated') === true,
	)
	await deleteTracks(client, asset.id, generated)
	const name = `${language === 'auto' ? 'Captions' : languageName(language)} (auto-generated)`
	const created = await client.generateSubtitles(asset.id, source.id, [
		{ language_code: language, name },
	])
	// Provider JSON: an empty body resolves `undefined`.
	const tracks: readonly MuxTrack[] = Array.isArray(created) ? created : []
	const track = tracks.find((t) => t.language_code === language) ?? tracks[0]
	return {
		generated: true,
		label: track?.name ?? name,
		language: track?.language_code ?? language,
		status: muxTrackStatus(track?.status),
	}
}

export const buildCaptions = (client: MuxClient): NonNullable<VideoProvider['captions']> => ({
	generate: async (ref, language) => generateCaption(client, ref, language),
	list: async (ref) => {
		const asset = await client.getAsset(requireAssetId(ref))
		return muxTracksToCaptions(asset.tracks)
	},
	remove: async (ref, language) => {
		const asset = await client.getAsset(requireAssetId(ref))
		await deleteTracks(client, asset.id, textTracks(asset, language))
	},
	upload: async (ref, language, _vtt, context) => uploadCaption(client, ref, language, context),
})

/** @description The neutral form of a track Mux just created or renamed. */
const audioTrackOf = (track: MuxTrack): AudioTrack => {
	const [audio] = muxTracksToAudio([track])
	if (audio === undefined) {
		throw httpError(502, `Mux returned an audio track that cannot be used (${track.status})`)
	}
	return audio
}

export const buildAudioTracks = (client: MuxClient): NonNullable<VideoProvider['audioTracks']> => ({
	add: async (ref, { label, language, url }) => {
		const languageCode = nonEmpty(language)
		if (languageCode === undefined) {
			throw httpError(400, 'Mux needs a language tag for audio tracks')
		}
		const track = await client.createTrack(requireAssetId(ref), {
			language_code: languageCode,
			name: label,
			type: 'audio',
			url,
		})
		return audioTrackOf({ language_code: languageCode, name: label, ...track, type: 'audio' })
	},
	list: async (ref) => {
		const asset = await client.getAsset(requireAssetId(ref))
		return muxTracksToAudio(asset.tracks)
	},
	remove: async (ref, id) => client.deleteTrack(requireAssetId(ref), id),
	update: async (ref, id, { label }) => {
		const track = await client.updateTrack(requireAssetId(ref), id, { name: label })
		return audioTrackOf({ ...track, type: 'audio' })
	},
})

const downloadsOf = (options: ResolvedMuxVideoOptions, asset: MuxAsset): Downloads => {
	const publicId = nonEmpty(isSignedAsset(asset) ? null : currentPlaybackId(asset))
	return muxDownloadsToNeutral(asset, (file) =>
		publicId === undefined ? null : muxStaticRenditionUrl(publicId, file, options.delivery.stream),
	)
}

const createDownload = async (
	{ client, options }: MuxContext,
	ref: ProviderRef,
	type: DownloadType,
): Promise<Downloads> => {
	const assetId = requireAssetId(ref)
	const asset = await client.getAsset(assetId)
	assertStaticRenditions(asset)
	const existing = findStaticRendition(asset, type)
	const existingId = nonEmpty(existing?.id)
	if (
		existingId !== undefined &&
		(existing?.status === 'errored' || existing?.status === 'skipped')
	) {
		await client.deleteStaticRendition(assetId, existingId)
	} else if (existing) {
		return downloadsOf(options, asset)
	}
	await client.createStaticRendition(assetId, MUX_DOWNLOAD_RESOLUTIONS[type])
	return downloadsOf(options, await client.getAsset(assetId))
}

export const buildDownloads = (context: MuxContext): NonNullable<VideoProvider['downloads']> => ({
	create: async (ref, type) => createDownload(context, ref, type),
	list: async (ref) =>
		downloadsOf(context.options, await context.client.getAsset(requireAssetId(ref))),
	remove: async (ref, type) => {
		const asset = await context.client.getAsset(requireAssetId(ref))
		assertStaticRenditions(asset)
		const fileId = nonEmpty(findStaticRendition(asset, type)?.id)
		if (fileId !== undefined) {
			await context.client.deleteStaticRendition(asset.id, fileId)
		}
	},
})

/** @description A webhook body (provider JSON) is a Mux event when it has a `type`. */
const isMuxEvent = (value: unknown): value is MuxWebhookEvent =>
	isRecord(value) && typeof value.type === 'string'

/**
 * @description The webhook handler. `options` is read on every call, so the secret can be rotated
 * at runtime.
 */
export const buildWebhook = (options: ResolvedMuxVideoOptions): ProviderWebhook => ({
	handle: async ({ headers, rawBody }) => {
		const verification = verifyMuxWebhookSignature({
			header: headers.get(MUX_SIGNATURE_HEADER),
			rawBody,
			secret: options.webhook.secret ?? '',
			toleranceSeconds: options.webhook.toleranceSeconds,
		})
		if (!verification.ok) {
			return { ok: false, reason: `invalid signature (${verification.reason})`, status: 401 }
		}
		let event: unknown
		try {
			event = JSON.parse(rawBody)
		} catch {
			return { ok: false, reason: 'Invalid JSON body', status: 400 }
		}
		if (!isMuxEvent(event)) {
			return { ok: false, reason: 'Webhook payload has no type', status: 400 }
		}
		const ref = muxEventRef(event)
		const id: unknown = event.id
		// No `asset`: the core reads the current state, so duplicate or out-of-order deliveries are harmless.
		return {
			events: ref ? [{ eventId: typeof id === 'string' ? id : undefined, ref }] : [],
			ok: true,
		}
	},
})
