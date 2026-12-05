/** @description Uploads and imports of {@link BunnyStreamProvider}. */
import { randomBytes } from 'node:crypto'

import type {
	DirectUpload,
	ImportInput,
	ServerUploadInput,
	UploadInput,
} from '../../core/provider.js'
import { nonEmpty } from '../guards.js'
import { ignoreError } from '../http.js'
import { BunnyStreamError } from './client.js'
import { toMetaTags } from './mapping.js'
import type { BunnyContext } from './providerShared.js'
import { thumbnailMs } from './providerShared.js'
import { tusUploadSignature } from './signing.js'
import type { BunnyVideo } from './types.js'

/** @description `collectionId` / `thumbnailTime` settings of a new video, omitting unset ones. */
const creationSettings = (
	{ options }: BunnyContext,
	thumbnailTime: unknown,
): { collectionId?: string; thumbnailTime?: number } => {
	const collectionId = nonEmpty(options.collectionId)
	const ms = thumbnailMs(thumbnailTime)
	return {
		...(collectionId === undefined ? {} : { collectionId }),
		...(ms === undefined ? {} : { thumbnailTime: ms }),
	}
}

/**
 * @description Creates a video, then stores meta tags (plugin `meta` and the creator) when there
 * are any.
 */
const createVideo = async (
	context: BunnyContext,
	input: Pick<UploadInput, 'creator' | 'meta' | 'thumbnailTime' | 'title'>,
): Promise<BunnyVideo> => {
	const { client } = context
	const video = await client.createVideo({
		...creationSettings(context, input.thumbnailTime),
		title: input.title,
	})
	const metaTags = toMetaTags(input.meta, input.creator)
	if (metaTags.length > 0) {
		try {
			await client.updateVideo(video.guid, { metaTags })
		} catch (error) {
			await client.deleteVideo(video.guid).catch(ignoreError)
			throw error
		}
		video.metaTags = metaTags
	}
	return video
}

/**
 * @description Creates the video, then signs a tus upload the browser sends straight to Bunny
 * (`AuthorizationSignature` = SHA256(libraryId + apiKey + expires + videoId)). The API key itself
 * never leaves the server.
 */
export const createDirectUpload = async (
	context: BunnyContext,
	input: UploadInput,
): Promise<DirectUpload> => {
	const { options } = context
	const video = await createVideo(context, input)
	const expires = Math.floor(Date.now() / 1000) + options.upload.tusSignatureTtlSeconds
	const { libraryId } = options
	const chunkSize = options.upload.tusChunkSize
	const collection = nonEmpty(options.collectionId)
	const ms = thumbnailMs(input.thumbnailTime)
	return {
		...(chunkSize === undefined || chunkSize === 0 ? {} : { chunkSize }),
		endpoint: options.upload.tusEndpoint,
		headers: {
			AuthorizationExpire: String(expires),
			AuthorizationSignature: tusUploadSignature({
				apiKey: options.apiKey,
				expires,
				libraryId,
				videoId: video.guid,
			}),
			LibraryId: libraryId,
			VideoId: video.guid,
		},
		metadata: {
			title: input.title,
			...(collection === undefined ? {} : { collection }),
			...(ms === undefined ? {} : { thumbnailTime: String(ms) }),
		},
		protocol: 'tus',
		ref: { assetId: video.guid },
	}
}

/**
 * @description Has Bunny fetch the video. Bunny documents no video id in the response, so when it doesn't send
 * one the video is found by a unique temporary title, which is then replaced by the real one.
 * Resolves the video's guid.
 */
export const importFromUrl = async (context: BunnyContext, input: ImportInput): Promise<string> => {
	const { client } = context
	const marker = `pvs-import-${randomBytes(8).toString('hex')}`
	const result = await client.fetchVideo(
		{ title: marker, url: input.url },
		creationSettings(context, input.thumbnailTime),
	)
	let guid = nonEmpty(result.guid)
	if (guid === undefined) {
		const found = await client.listVideos({
			itemsPerPage: 100,
			orderBy: 'date',
			page: 1,
			search: marker,
		})
		guid = nonEmpty((found.items ?? []).find((v) => v.title === marker)?.guid)
	}
	if (guid === undefined) {
		throw new BunnyStreamError(
			'Bunny Stream accepted the import, but the new video could not be found',
			502,
		)
	}
	const videoId = guid
	await client
		.updateVideo(videoId, { metaTags: toMetaTags(input.meta, input.creator), title: input.title })
		.catch(async (error: unknown) => {
			await client.deleteVideo(videoId).catch(ignoreError)
			throw error
		})
	return videoId
}

/** @description Creates the video and uploads the file in one request. Resolves the video's guid. */
export const uploadFile = async (
	context: BunnyContext,
	input: ServerUploadInput,
): Promise<string> => {
	const { client } = context
	const video = await createVideo(context, input)
	try {
		await client.uploadVideo(video.guid, input.file)
	} catch (error) {
		await client.deleteVideo(video.guid).catch(ignoreError)
		throw error
	}
	return video.guid
}
