import type { PayloadRequest } from 'payload'

import type { AudioTrack, VideoProvider } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { absoluteUrl } from '../utils/request.js'
import { mirror } from './captions.js'
import { filled, httpError, missingMethod, PKG, refOf, unsupported, untyped } from './shared.js'
import type { AudioTrackInput, AudioTrackPatch } from './types.js'

type AudioResult = Promise<{ audioTrack: AudioTrack; audioTracks: AudioTrack[] }>
type AudioRow = NonNullable<VideoDoc['audioTracks']>[number]

export const audioOf = (
	service: VideoService,
	doc: VideoDoc,
): NonNullable<VideoProvider['audioTracks']> => {
	const provider = service.providerFor(doc)
	if (!service.options.audioTracks.enabled) {
		throw httpError(404, 'Audio tracks are turned off (`audioTracks: false`)')
	}
	return provider.audioTracks ?? unsupported(service.providers, provider, 'audio tracks')
}

const audioRow = (t: AudioRow) => ({
	isDefault: Boolean(t.isDefault),
	label: t.label ?? null,
	language: t.language ?? null,
	status: t.status ?? null,
	trackId: t.trackId,
})

export const syncAudioTracks = async (
	service: VideoService,
	doc: VideoDoc,
	req: PayloadRequest,
): Promise<AudioTrack[]> => {
	const tracks = await audioOf(service, doc).list(refOf(doc))
	const next = tracks.map((t) =>
		audioRow({
			isDefault: t.default,
			label: t.label,
			language: t.language,
			status: t.status,
			trackId: t.id,
		}),
	)
	await mirror(
		service,
		doc,
		{ audioTracks: next },
		(doc.audioTracks ?? []).map((t) => audioRow(t)),
		req,
	)
	return tracks
}

/** @description Validates a track name: 1–100 characters, unique on the video. */
const audioLabel = (doc: VideoDoc, label: string | undefined, trackId?: string): string => {
	const value = label?.trim()
	if (!filled(value) || value.length > 100) {
		throw httpError(400, '`label` must be 1 to 100 characters')
	}
	if ((doc.audioTracks ?? []).some((t) => t.trackId !== trackId && t.label === value)) {
		throw httpError(409, `This video already has an audio track named "${value}"`)
	}
	return value
}

/** @description A `sourceCollection` file, or null when it doesn't exist or `req` can't read it. */
const findSourceFile = async (
	collection: string,
	id: number | string,
	req: PayloadRequest,
): Promise<null | Record<string, unknown>> =>
	req.payload
		// Editors may only use files they can read; server code without a user isn't limited.
		.findByID({
			id,
			collection: untyped(collection),
			depth: 0,
			overrideAccess: !req.user,
			req,
			...(req.user ? { user: req.user } : {}),
		})
		.catch(() => null)

/**
 * @description The URL the provider downloads a `sourceCollection` file from. The caller must be
 * able to read the file.
 */
const audioSourceUrl = async (
	service: VideoService,
	id: number | string,
	req: PayloadRequest,
): Promise<string> => {
	const { sourceCollection, sourceUrl } = service.options.audioTracks
	if (!filled(sourceCollection)) {
		throw httpError(
			400,
			'Set `audioTracks.sourceCollection` to add audio tracks from uploaded files',
		)
	}
	const file = await findSourceFile(sourceCollection, id, req)
	if (!file) {
		throw httpError(404, 'Audio file not found')
	}
	const custom = sourceUrl ? await sourceUrl({ doc: file, req }) : undefined
	const fileUrl = typeof file.url === 'string' ? file.url : ''
	const url = absoluteUrl(filled(custom) ? custom : fileUrl, req)
	if (!filled(url)) {
		throw httpError(
			500,
			`[${PKG}] set \`serverURL\` in your Payload config: the provider downloads audio files from it`,
		)
	}
	return url
}

export const addAudioTrack = async (
	service: VideoService,
	doc: VideoDoc,
	input: AudioTrackInput,
	req: PayloadRequest,
): AudioResult => {
	const audio = audioOf(service, doc)
	const label = audioLabel(doc, input.label)
	const provider = service.providerFor(doc)
	const caps = provider.capabilities.audioTracks
	const needsLanguage = caps !== undefined && caps !== false && caps.language
	if (needsLanguage && !filled(input.language)) {
		throw httpError(400, `${provider.label} needs a \`language\` for audio tracks`)
	}
	const url =
		input.source !== undefined && input.source !== ''
			? await audioSourceUrl(service, input.source, req)
			: input.url
	if (!filled(url) || !/^https?:\/\/\S+$/u.test(url)) {
		throw httpError(400, 'An http(s) `url` of the audio file (or a `source` file) is required')
	}
	const audioTrack = await audio.add(refOf(doc), {
		label,
		language: filled(input.language) ? input.language : undefined,
		url,
	})
	return { audioTrack, audioTracks: await service.syncAudioTracks(doc, req) }
}

/** @description The change a patch asks for, checked against what the provider allows. */
const audioChange = (
	service: VideoService,
	doc: VideoDoc,
	patch: AudioTrackPatch & { trackId: string },
): AudioTrackPatch => {
	const provider = service.providerFor(doc)
	const caps = provider.capabilities.audioTracks
	const { rename, setDefault } =
		caps === undefined || caps === false ? { rename: false, setDefault: false } : caps
	const change: AudioTrackPatch = {}
	if (patch.label !== undefined) {
		service.providers.require(provider, 'renaming audio tracks', rename)
		change.label = audioLabel(doc, patch.label, patch.trackId)
	}
	// Typed `true`, but requests may send anything.
	const makeDefault: unknown = patch.default
	if (makeDefault !== undefined) {
		service.providers.require(provider, 'default audio tracks', setDefault)
		if (!makeDefault) {
			throw httpError(400, 'A default track can only be replaced: make another track the default')
		}
		change.default = true
	}
	if (Object.keys(change).length === 0) {
		throw httpError(400, 'Nothing to change: pass `label` or `default`')
	}
	return change
}

export const updateAudioTrack = async (
	service: VideoService,
	doc: VideoDoc,
	update: { patch: AudioTrackPatch; trackId: string },
	req: PayloadRequest,
): AudioResult => {
	const { patch, trackId } = update
	const audio = audioOf(service, doc)
	const change = audioChange(service, doc, { ...patch, trackId })
	const audioTrack = audio.update
		? await audio.update(refOf(doc), trackId, change)
		: missingMethod('audioTracks.update')
	return { audioTrack, audioTracks: await service.syncAudioTracks(doc, req) }
}
