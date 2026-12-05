import type { PayloadRequest } from 'payload'

import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'
import { findDefaultWatermark, resolveWatermark } from '../watermarks.js'
import { filled, firstFilled, httpError, unsupported, untyped, withoutExtension } from './shared.js'
import type { ImportFromUrlArgs, UploadFileArgs, WatermarkChoices } from './types.js'
import { createDocForAsset, creatorFor, watermarkData, watermarkInput } from './uploads.js'

const parseImportUrl = (url: string): URL => {
	let parsed: URL
	try {
		parsed = new URL(url)
	} catch {
		throw httpError(400, 'url must be a valid absolute URL')
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		throw httpError(400, 'url must use http or https')
	}
	return parsed
}

/** @description The title of an imported video: the given one, else the URL's file name. */
const importTitle = (given: null | string | undefined, parsed: URL): string => {
	if (filled(given)) {
		return given
	}
	const fromPath = withoutExtension(decodeURIComponent(parsed.pathname.split('/').pop() ?? ''))
	return filled(fromPath) ? fromPath : 'Imported video'
}

export const importFromUrl = async (
	service: VideoService,
	args: ImportFromUrlArgs,
	req: PayloadRequest,
): Promise<VideoDoc> => {
	const parsed = parseImportUrl(args.url)
	const provider = service.provider(args.provider)
	if (!provider.importFromUrl) {
		return unsupported(service.providers, provider, 'importing videos from a URL')
	}
	const title = importTitle(args.data?.title, parsed)
	const signedPlayback = service.signedFor(provider, args.signedPlayback)
	const thumbnailTime = args.data?.thumbnailTime ?? service.options.upload.thumbnailTime
	const watermark = await resolveWatermark(service, provider.id, args.watermark, req)
	const asset = await provider.importFromUrl({
		allowedOrigins: args.data?.allowedOrigins ?? undefined,
		creator: creatorFor(service, req),
		meta: args.data?.meta ?? undefined,
		signedPlayback,
		thumbnailTime,
		title,
		url: parsed.toString(),
		...watermarkInput(watermark),
	})
	return createDocForAsset(service, asset, {
		data: {
			...args.data,
			thumbnailTime: thumbnailTime ?? null,
			title,
			...watermarkData(service, watermark),
		},
		provider,
		req,
	})
}

export const uploadFile = async (
	service: VideoService,
	args: UploadFileArgs,
	req: PayloadRequest,
): Promise<VideoDoc> => {
	const provider = service.provider(args.provider)
	if (!provider.uploadFile) {
		return unsupported(service.providers, provider, 'server-side uploads')
	}
	const watermark = await resolveWatermark(service, provider.id, args.watermark, req)
	const title =
		firstFilled(
			args.data?.title,
			args.filename === undefined ? undefined : withoutExtension(args.filename),
		) ?? 'Untitled video'
	const thumbnailTime = args.data?.thumbnailTime ?? service.options.upload.thumbnailTime
	const asset = await provider.uploadFile({
		allowedOrigins: args.data?.allowedOrigins ?? undefined,
		creator: creatorFor(service, req),
		file: args.file,
		filename: args.filename,
		meta: args.data?.meta ?? undefined,
		signedPlayback: service.signedFor(provider, args.signedPlayback),
		thumbnailTime,
		title,
		...watermarkInput(watermark),
	})
	return createDocForAsset(service, asset, {
		data: {
			...args.data,
			thumbnailTime: thumbnailTime ?? null,
			title,
			...watermarkData(service, watermark),
		},
		provider,
		req,
	})
}

export const listWatermarks = async (
	service: VideoService,
	req: PayloadRequest,
): Promise<WatermarkChoices> => {
	const options = service.options.watermarks
	if (!options) {
		return { default: null, watermarks: [] }
	}
	const { docs } = await req.payload.find({
		collection: untyped(options.slug),
		depth: 0,
		limit: 200,
		overrideAccess: !req.user,
		pagination: false,
		req,
		sort: 'name',
		...(req.user ? { user: req.user } : {}),
	})
	const found: WatermarkChoices['watermarks'] = untyped(docs)
	const watermarks = found.map(({ id, name }) => ({ id, name }))
	const fallback = await findDefaultWatermark(service, req)
	return {
		default: fallback && watermarks.some((w) => w.id === fallback.id) ? fallback.id : null,
		watermarks,
	}
}
