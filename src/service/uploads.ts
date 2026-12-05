import type { PayloadRequest } from 'payload'

import type { DirectUpload, NeutralAsset, VideoProvider } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { CreateUploadResult, VideoDoc } from '../types.js'
import { resolveWatermark } from '../watermarks.js'
import { createDocSilently, updateDocSilently } from './docs.js'
import type { DocData } from './shared.js'
import {
	assetToDocData,
	docTitle,
	filled,
	firstFilled,
	formatSize,
	httpError,
	ignore,
	matchesAllowedType,
	shorterOf,
	withoutExtension,
} from './shared.js'
import { reconcileSigning } from './signing.js'
import type { CreateUploadArgs, UploadRulesInput } from './types.js'

type Watermark = Awaited<ReturnType<typeof resolveWatermark>>

export const creatorFor = (service: VideoService, req: PayloadRequest): string | undefined => {
	const custom = service.options.upload.creator?.(req)
	const value = custom ?? (req.user ? String(req.user.id) : undefined)
	return filled(value) ? value.slice(0, 64) : undefined
}

/** @description The `watermark` field of a new video, when the collection has it (`watermarks`). */
export const watermarkData = (service: VideoService, watermark: Watermark): DocData =>
	service.options.watermarks ? { watermark: watermark?.id ?? null } : {}

/** @description The `watermark` input of a provider call, when one is burned in. */
export const watermarkInput = (watermark: Watermark) =>
	watermark ? { watermark: watermark.input } : {}

export const checkUploadRules = async (
	service: VideoService,
	input: UploadRulesInput,
): Promise<void> => {
	const { allowedTypes, maxFileSize, validate } = service.options.upload
	if (input.size !== undefined && maxFileSize !== undefined && input.size > maxFileSize) {
		throw httpError(413, `Videos can be at most ${formatSize(maxFileSize)}`)
	}
	if (
		input.size !== undefined &&
		allowedTypes !== undefined &&
		allowedTypes.length > 0 &&
		!matchesAllowedType(allowedTypes, input)
	) {
		throw httpError(415, `This file type isn't allowed. Allowed: ${allowedTypes.join(', ')}`)
	}
	if (validate) {
		const provider =
			firstFilled(input.doc?.provider, input.provider, service.providers.defaultId) ?? ''
		const result = await validate({ ...input, provider })
		if (result !== true) {
			throw httpError(
				400,
				typeof result === 'string' && result !== '' ? result : 'This upload was refused',
			)
		}
	}
}

/** @description The document an upload replaces (`args.id`), and the provider the upload goes to. */
const uploadTarget = async (
	service: VideoService,
	args: CreateUploadArgs,
	req: PayloadRequest,
): Promise<{ existing: undefined | VideoDoc; provider: VideoProvider }> => {
	const existing = args.id === undefined ? undefined : await service.findDoc(args.id, req)
	const stored =
		existing !== undefined && firstFilled(existing.assetId, existing.uploadId) !== undefined
	const existingProvider = stored ? existing.provider : undefined
	if (filled(existingProvider) && filled(args.provider) && args.provider !== existingProvider) {
		throw httpError(
			400,
			`This video is stored on "${existingProvider}"; a replacement must use the same provider`,
		)
	}
	return {
		existing,
		provider: service.provider(filled(existingProvider) ? existingProvider : args.provider),
	}
}

interface UploadSettings {
	allowedOrigins: null | string[] | undefined
	creator: string | undefined
	signedPlayback: boolean
	thumbnailTime: null | number | undefined
	title: string
	watermark: Watermark
}

const uploadSettings = async (
	service: VideoService,
	args: CreateUploadArgs,
	target: { existing: undefined | VideoDoc; provider: VideoProvider },
	req: PayloadRequest,
): Promise<UploadSettings> => {
	const { existing, provider } = target
	const title =
		firstFilled(
			args.data?.title,
			docTitle(existing),
			args.filename === undefined ? undefined : withoutExtension(args.filename),
		) ?? 'Untitled video'
	const signedPlayback = service.signedFor(
		provider,
		args.signedPlayback ?? existing?.signedPlayback ?? undefined,
	)
	const allowedOrigins = args.data?.allowedOrigins ?? existing?.allowedOrigins ?? undefined
	const thumbnailTime =
		args.data?.thumbnailTime ?? existing?.thumbnailTime ?? service.options.upload.thumbnailTime
	const creator = creatorFor(service, req)
	const watermark = await resolveWatermark(service, provider.id, args.watermark, req)
	return { allowedOrigins, creator, signedPlayback, thumbnailTime, title, watermark }
}

const pendingDocData = (
	service: VideoService,
	args: CreateUploadArgs,
	provider: VideoProvider,
	settings: UploadSettings,
	upload: DirectUpload,
): DocData => {
	const { ref } = upload
	return {
		...args.data,
		allowedOrigins: settings.allowedOrigins ?? [],
		assetId: ref.assetId ?? null,
		creator: settings.creator ?? null,
		duration: null,
		error: { code: null, message: null },
		height: null,
		playbackId: ref.playbackId ?? null,
		progress: null,
		provider: provider.id,
		providerData: null,
		readyAt: null,
		readyToStream: false,
		signedPlayback: settings.signedPlayback,
		size: args.size,
		status: 'waiting',
		thumbnailTime: settings.thumbnailTime ?? null,
		title: settings.title,
		uploadedAt: null,
		uploadId: ref.uploadId ?? null,
		...watermarkData(service, settings.watermark),
		width: null,
	}
}

/**
 * @description Points an existing document at its replacement upload. The previous asset is kept
 * until the replacement is ready (deleted in applyAsset), so a cancelled or failed replacement
 * upload never loses the original.
 */
const replaceUpload = async (
	service: VideoService,
	existing: VideoDoc,
	docData: DocData,
	context: { provider: VideoProvider; ref: DirectUpload['ref']; req: PayloadRequest },
): Promise<VideoDoc> => {
	const { provider, ref, req } = context
	const previousId = existing.assetId
	const changed = filled(previousId) && previousId !== ref.assetId
	const replacedAssetId =
		changed && existing.status === 'ready' ? previousId : (existing.replacedAssetId ?? null)
	if (changed && previousId !== replacedAssetId) {
		// The previous upload never became ready – nothing worth keeping.
		await provider
			.deleteAsset({ assetId: previousId })
			.catch(async (error: unknown) => service.recordFailedDelete(provider, previousId, error, req))
	} else if (
		!filled(previousId) &&
		filled(existing.uploadId) &&
		existing.uploadId !== ref.uploadId
	) {
		// A previous upload that never produced an asset (two-step providers): cancel it.
		await provider.deleteAsset({ uploadId: existing.uploadId }).catch(ignore)
	}
	return updateDocSilently(
		service.collectionSlug,
		existing.id,
		{ ...docData, audioTracks: [], captions: [], downloads: {}, replacedAssetId },
		req,
	)
}

export const createUpload = async (
	service: VideoService,
	args: CreateUploadArgs,
	req: PayloadRequest,
): Promise<CreateUploadResult> => {
	const { size } = args
	if (!Number.isFinite(size) || size <= 0) {
		throw httpError(400, 'size must be a positive number of bytes')
	}
	const target = await uploadTarget(service, args, req)
	const { existing, provider } = target
	const settings = await uploadSettings(service, args, target, req)

	const upload = await provider.createDirectUpload({
		allowedOrigins: settings.allowedOrigins ?? undefined,
		creator: settings.creator,
		docId: existing?.id,
		filename: args.filename,
		maxDurationSeconds: shorterOf(
			args.maxDurationSeconds,
			service.options.upload.maxDurationSeconds,
		),
		meta: args.data?.meta ?? existing?.meta ?? undefined,
		origin: args.origin,
		signedPlayback: settings.signedPlayback,
		size,
		thumbnailTime: settings.thumbnailTime ?? undefined,
		title: settings.title,
		...watermarkInput(settings.watermark),
	})
	const { ref } = upload
	const docData = pendingDocData(service, args, provider, settings, upload)

	let doc: VideoDoc
	try {
		doc = existing
			? await replaceUpload(service, existing, docData, { provider, ref, req })
			: await createDocSilently(service.collectionSlug, docData, req)
	} catch (error) {
		// Don't leave orphaned pending uploads around at the provider.
		if (filled(ref.assetId) || filled(ref.uploadId)) {
			await provider.deleteAsset(ref).catch(ignore)
		}
		throw error
	}

	return {
		...(filled(ref.assetId) ? { assetId: ref.assetId } : {}),
		id: doc.id,
		provider: provider.id,
		upload,
	}
}

export const createDocForAsset = async (
	service: VideoService,
	asset: NeutralAsset,
	context: {
		data: DocData
		deleteAssetOnFailure?: boolean
		provider: VideoProvider
		req: PayloadRequest
	},
): Promise<VideoDoc> => {
	const { data, deleteAssetOnFailure = true, provider, req } = context
	try {
		const fromAsset = assetToDocData(
			provider.id,
			await reconcileSigning(service, provider, asset, {}, req),
		)
		return await createDocSilently(
			service.collectionSlug,
			{
				...data,
				...fromAsset,
				// A requested poster position wins until it has been applied (see applyAsset).
				thumbnailTime: data.thumbnailTime ?? fromAsset.thumbnailTime ?? null,
				title: data.title,
			},
			req,
		)
	} catch (error) {
		if (deleteAssetOnFailure) {
			await provider.deleteAsset({ assetId: asset.assetId }).catch(ignore)
		}
		throw error
	}
}
