/** @description Helpers shared by the {@link BunnyStreamProvider} modules. */
import type { ProviderRef } from '../../core/provider.js'
import { isRecord, nonEmpty } from '../guards.js'
import type { BunnyStreamClient } from './client.js'
import type { ResolvedBunnyStreamOptions } from './options.js'
import type { BunnyVideo } from './types.js'
import { cdnFileUrl, videoFileSigner } from './urls.js'

export interface BunnyContext {
	client: BunnyStreamClient
	options: ResolvedBunnyStreamOptions
}

/** @description Bunny generates five thumbnails per video (`thumbnail_1.jpg` … `thumbnail_5.jpg`). */
export const BUNNY_POSTER_CHOICES = 5

export const posterChoiceFile = (choice: number): string => {
	if (!(Number.isInteger(choice) && choice >= 1 && choice <= BUNNY_POSTER_CHOICES)) {
		throw Object.assign(
			new Error(`Bunny poster choices are 1 to ${BUNNY_POSTER_CHOICES} (got ${choice})`),
			{ status: 400 },
		)
	}
	return `thumbnail_${choice}.jpg`
}

export const requireGuid = (ref: ProviderRef): string => {
	const guid = nonEmpty(ref.assetId)
	if (guid === undefined) {
		throw new Error('[payload-video-streaming] bunny: this video has no Bunny Stream video id')
	}
	return guid
}

/**
 * @description A stored `providerData` as the (partial) Bunny video it was written from
 * (`videoToAsset`); its fields are read defensively.
 */
const isStoredVideo = (value: unknown): value is Partial<BunnyVideo> => isRecord(value)

export const storedVideo = (providerData: unknown): Partial<BunnyVideo> | undefined =>
	isStoredVideo(providerData) ? providerData : undefined

/** @description The poster position Bunny takes at creation, in milliseconds. */
export const thumbnailMs = (thumbnailTime: unknown): number | undefined =>
	typeof thumbnailTime === 'number' ? Math.round(thumbnailTime * 1000) : undefined

/**
 * @description Builds CDN file URLs for a video: signed with the CDN token key when the library's
 * videos are signed, plain otherwise.
 */
export const cdnFileSigner = (
	options: ResolvedBunnyStreamOptions,
	guid: string,
	expires: number,
): ((file: string) => string) => {
	const { cdnBaseUrl, playback } = options
	const key = options.signedPlayback ? nonEmpty(options.cdnTokenKey) : undefined
	if (key === undefined) {
		return (file) => cdnFileUrl(cdnBaseUrl, guid, file)
	}
	const sign = videoFileSigner(cdnBaseUrl, guid, {
		countries: playback.tokenCountries,
		expires,
		ignoreParams: playback.ignoreTokenParams,
		key,
	})
	return (file) => sign(file)
}
