/**
 * @description Watermark specs, provider profiles and upload-time resolution (see
 * `../watermarks.ts`).
 */
import type { PayloadRequest } from 'payload'
import { APIError } from 'payload'

import type { VideoProvider, WatermarkInput, WatermarkSpec } from '../core/provider.js'
import { WATERMARK_POSITIONS } from '../core/provider.js'
import type { VideoService } from '../service.js'
import { looseT, translate } from '../translations/index.js'
import type { ResolvedWatermarks, WatermarkDoc } from '../types.js'
import { untyped } from '../utils/dynamicCollection.js'
import { errorMessage, isNonEmptyString, isRecord, isTruthy } from '../utils/guards.js'

const PKG = 'payload-video-streaming'

type Profiles = NonNullable<WatermarkDoc['profiles']>
interface Watermark {
	id: null | number | string
	input: null | WatermarkInput
}

/**
 * @description An error Payload shows to the editor (and the plugin's endpoints answer with
 * `status`).
 */
export const httpError = (status: number, message: string): Error => new APIError(message, status)

const num = (value: unknown, fallback: number): number =>
	typeof value === 'number' && Number.isFinite(value) ? value : fallback

const positionOf = (value: unknown): WatermarkSpec['position'] =>
	WATERMARK_POSITIONS.find((position) => position === value) ?? 'top-right'

/** @description A watermark document in neutral form, with the defaults applied. */
const watermarkSpec = (doc: Partial<WatermarkDoc>): WatermarkSpec => ({
	imageUrl: doc.imageUrl ?? '',
	margin: num(doc.margin, 5),
	name: doc.name ?? '',
	opacity: num(doc.opacity, 100),
	position: positionOf(doc.position),
	scale: num(doc.scale, 15),
})

/**
 * @description Identifies what a provider profile was made from: a profile is replaced when this
 * changes (not the name).
 */
const watermarkKey = (spec: WatermarkSpec): string =>
	JSON.stringify([spec.imageUrl, spec.position, spec.margin, spec.scale, spec.opacity])

const createProfile = async (
	watermarks: NonNullable<VideoProvider['watermarks']>,
	provider: VideoProvider,
	spec: WatermarkSpec,
	req: PayloadRequest,
): Promise<string> => {
	try {
		return await watermarks.createProfile(spec)
	} catch (error) {
		const message = translate(looseT(req.t), 'payload-video-streaming:watermarkProfileFailed', {
			error: errorMessage(error),
			provider: provider.label,
		})
		req.payload.logger.error({ error, msg: `[${PKG}] ${message}` })
		throw httpError(400, message)
	}
}

/**
 * @description Creates the profiles missing for the current settings at providers that keep
 * profiles.
 */
export const ensureWatermarkProfiles = async (
	service: VideoService,
	doc: Partial<WatermarkDoc>,
	req: PayloadRequest,
	only?: string,
): Promise<Profiles> => {
	const spec = watermarkSpec(doc)
	const key = watermarkKey(spec)
	const profiles = { ...doc.profiles }
	for (const provider of service.providers.all) {
		const { watermarks } = provider
		const skip =
			(isNonEmptyString(only) && provider.id !== only) || profiles[provider.id]?.key === key
		if (isTruthy(watermarks) && !skip) {
			profiles[provider.id] = { id: await createProfile(watermarks, provider, spec, req), key }
		}
	}
	return profiles
}

/** @description Deletes provider profiles not in `keep` (best effort). */
export const deleteProfiles = async (
	service: VideoService,
	profiles: WatermarkDoc['profiles'],
	req: PayloadRequest,
	keep: WatermarkDoc['profiles'] = {},
): Promise<void> => {
	for (const [providerId, profile] of Object.entries(profiles ?? {})) {
		const profileId: unknown = isRecord(profile) ? profile.id : undefined
		if (
			isNonEmptyString(profileId) &&
			keep?.[providerId]?.id !== profileId &&
			service.providers.has(providerId)
		) {
			const provider = service.providers.get(providerId)
			await provider.watermarks?.deleteProfile(profileId).catch((error: unknown) => {
				req.payload.logger.warn({
					error,
					msg: `[${PKG}] could not delete ${provider.label} watermark profile ${profileId}`,
				})
			})
		}
	}
}

/** @description The watermark named by `watermarks.default`, if it exists. */
export const findDefaultWatermark = async (
	service: VideoService,
	req: PayloadRequest,
): Promise<null | WatermarkDoc> => {
	const options = service.options.watermarks
	if (!isNonEmptyString(options?.default)) {
		return null
	}
	const { docs } = await req.payload.find({
		collection: untyped(options.slug),
		depth: 0,
		limit: 1,
		overrideAccess: true,
		pagination: false,
		req,
		where: { name: { equals: options.default } },
	})
	const found: (undefined | WatermarkDoc)[] = untyped(docs)
	return found[0] ?? null
}

/** @description The watermark document an upload chose (`choice` is set, not null or empty). */
const findChosenWatermark = async (
	options: ResolvedWatermarks,
	choice: number | string,
	req: PayloadRequest,
): Promise<WatermarkDoc> => {
	const doc: null | WatermarkDoc = await req.payload
		.findByID({
			id: choice,
			collection: untyped(options.slug),
			depth: 0,
			overrideAccess: !req.user,
			req,
			...(req.user ? { user: req.user } : {}),
		})
		.then(
			(found): WatermarkDoc => untyped(found),
			() => null,
		)
	if (!doc) {
		throw httpError(400, `Unknown watermark "${String(choice)}"`)
	}
	return doc
}

/** @description The watermark's input for `provider`, creating its profile there when needed. */
const watermarkInput = async (
	service: VideoService,
	options: ResolvedWatermarks,
	provider: VideoProvider,
	doc: WatermarkDoc,
	req: PayloadRequest,
): Promise<WatermarkInput> => {
	if (!isNonEmptyString(doc.imageUrl)) {
		throw httpError(400, `The watermark "${doc.name}" has no image`)
	}
	const input: WatermarkInput = watermarkSpec(doc)
	if (provider.watermarks) {
		const profiles = await ensureWatermarkProfiles(service, doc, req, provider.id)
		const profile = profiles[provider.id]
		if (profile?.id !== doc.profiles?.[provider.id]?.id) {
			await req.payload.update({
				id: doc.id,
				collection: untyped(options.slug),
				data: untyped({ profiles }),
				depth: 0,
				overrideAccess: true,
				req,
			})
		}
		if (profile === undefined) {
			throw new TypeError(`[${PKG}] no ${provider.label} profile was made for "${doc.name}"`)
		}
		input.profileId = profile.id
	}
	return input
}

/**
 * @description An upload's watermark: an id, `null` for none, or undefined for `watermarks.default`. Resolves
 * `undefined` when nothing applies, so the provider's own options decide.
 */
export const resolveWatermark = async (
	service: VideoService,
	providerId: string,
	choice: null | number | string | undefined,
	req: PayloadRequest,
): Promise<undefined | Watermark> => {
	const options = service.options.watermarks
	if (!options) {
		if (choice !== undefined && choice !== null) {
			throw httpError(400, 'Watermarks are not enabled (set `watermarks` in the plugin options)')
		}
		return choice === null ? { id: null, input: null } : undefined
	}
	if (choice === null || choice === '') {
		return { id: null, input: null }
	}
	const provider = service.provider(providerId)
	const supported = Boolean(provider.capabilities.watermarks)
	let doc: null | WatermarkDoc
	if (choice === undefined) {
		if (!isNonEmptyString(options.default) || !supported) {
			return undefined
		}
		doc = await findDefaultWatermark(service, req)
		if (!doc) {
			req.payload.logger.warn(
				`[${PKG}] the default watermark "${options.default}" doesn't exist; uploading without one`,
			)
			return undefined
		}
	} else {
		service.providers.require(provider, 'watermarks', supported)
		doc = await findChosenWatermark(options, choice, req)
	}
	return { id: doc.id, input: await watermarkInput(service, options, provider, doc, req) }
}
