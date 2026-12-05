import type {
	Access,
	CollectionAfterChangeHook,
	CollectionAfterDeleteHook,
	CollectionBeforeChangeHook,
	CollectionConfig,
	Field,
	PayloadRequest,
} from 'payload'
import { APIError } from 'payload'

import type { WatermarkInput, WatermarkPosition, WatermarkSpec } from './core/provider.js'
import { WATERMARK_POSITIONS } from './core/provider.js'
import type { VideoService } from './service.js'
import { i18nLabel as l, translate } from './translations/index.js'
import type { LooseT } from './translations/index.js'
import type { ResolvedWatermarks, WatermarkDoc } from './types.js'
import { resolveCollectionAccess } from './utils/access.js'
import { resolveImageUrl } from './utils/imageUrl.js'

const PKG = 'payload-video-streaming'

/**
 * @description An error Payload shows to the editor (and the plugin's endpoints answer with
 * `status`).
 */
const httpError = (status: number, message: string): Error => new APIError(message, status)

const POSITION_LABELS = {
	'bottom-left': 'payload-video-streaming:watermarkPositionBottomLeft',
	'bottom-right': 'payload-video-streaming:watermarkPositionBottomRight',
	center: 'payload-video-streaming:watermarkPositionCenter',
	'top-left': 'payload-video-streaming:watermarkPositionTopLeft',
	'top-right': 'payload-video-streaming:watermarkPositionTopRight',
} as const

const num = (value: unknown, fallback: number): number =>
	typeof value === 'number' && Number.isFinite(value) ? value : fallback

/** @description A watermark document in neutral form, with the defaults applied. */
export const watermarkSpec = (doc: Partial<WatermarkDoc>): WatermarkSpec => ({
	imageUrl: doc.imageUrl ?? '',
	margin: num(doc.margin, 5),
	name: doc.name ?? '',
	opacity: num(doc.opacity, 100),
	position: WATERMARK_POSITIONS.includes(doc.position as WatermarkPosition)
		? (doc.position as WatermarkPosition)
		: 'top-right',
	scale: num(doc.scale, 15),
})

/**
 * @description Identifies what a provider profile was made from: a profile is replaced when this
 * changes (not the name).
 */
export const watermarkKey = (spec: WatermarkSpec): string =>
	JSON.stringify([spec.imageUrl, spec.position, spec.margin, spec.scale, spec.opacity])

/**
 * @description Creates the profiles missing for the current settings at providers that keep
 * profiles.
 */
export const ensureWatermarkProfiles = async (
	service: VideoService,
	doc: Partial<WatermarkDoc>,
	req: PayloadRequest,
	only?: string,
): Promise<NonNullable<WatermarkDoc['profiles']>> => {
	const spec = watermarkSpec(doc)
	const key = watermarkKey(spec)
	const profiles = { ...doc.profiles }
	for (const provider of service.providers.all) {
		if (
			(only && provider.id !== only) ||
			!provider.watermarks ||
			profiles[provider.id]?.key === key
		) {
			continue
		}
		try {
			profiles[provider.id] = { id: await provider.watermarks.createProfile(spec), key }
		} catch (error) {
			const message = translate(
				req.t as LooseT | undefined,
				'payload-video-streaming:watermarkProfileFailed',
				{
					error: (error as Error).message,
					provider: provider.label,
				},
			)
			req.payload.logger.error({ error, msg: `[${PKG}] ${message}` })
			throw httpError(400, message)
		}
	}
	return profiles
}

/** @description Deletes provider profiles not in `keep` (best effort). */
const deleteProfiles = async (
	service: VideoService,
	profiles: WatermarkDoc['profiles'],
	req: PayloadRequest,
	keep: WatermarkDoc['profiles'] = {},
) => {
	for (const [providerId, profile] of Object.entries(profiles ?? {})) {
		if (
			!profile?.id ||
			keep?.[providerId]?.id === profile.id ||
			!service.providers.has(providerId)
		) {
			continue
		}
		const provider = service.providers.get(providerId)
		await provider.watermarks?.deleteProfile(profile.id).catch((error: unknown) => {
			req.payload.logger.warn({
				error,
				msg: `[${PKG}] could not delete ${provider.label} watermark profile ${profile.id}`,
			})
		})
	}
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
): Promise<{ id: null | number | string; input: null | WatermarkInput } | undefined> => {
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
	let doc: null | WatermarkDoc = null
	if (choice === undefined) {
		if (!options.default || !supported) {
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
		doc = (await req.payload
			.findByID({
				id: choice,
				collection: options.slug as never,
				depth: 0,
				overrideAccess: !req.user,
				req,
				...(req.user ? { user: req.user } : {}),
			})
			.catch(() => null)) as null | WatermarkDoc
		if (!doc) {
			throw httpError(400, `Unknown watermark "${String(choice)}"`)
		}
	}
	if (!doc.imageUrl) {
		throw httpError(400, `The watermark "${doc.name}" has no image`)
	}
	const input: WatermarkInput = watermarkSpec(doc)
	if (provider.watermarks) {
		const profiles = await ensureWatermarkProfiles(service, doc, req, provider.id)
		if (profiles[provider.id]?.id !== doc.profiles?.[provider.id]?.id) {
			await req.payload.update({
				id: doc.id,
				collection: options.slug as never,
				data: { profiles } as never,
				depth: 0,
				overrideAccess: true,
				req,
			})
		}
		input.profileId = profiles[provider.id]!.id
	}
	return { id: doc.id, input }
}

/** @description The watermark named by `watermarks.default`, if it exists. */
export const findDefaultWatermark = async (
	service: VideoService,
	req: PayloadRequest,
): Promise<null | WatermarkDoc> => {
	const options = service.options.watermarks
	if (!options?.default) {
		return null
	}
	const { docs } = await req.payload.find({
		collection: options.slug as never,
		depth: 0,
		limit: 1,
		overrideAccess: true,
		pagination: false,
		req,
		where: { name: { equals: options.default } },
	})
	return (docs[0] as unknown as undefined | WatermarkDoc) ?? null
}

/** @description Builds the watermarks collection (`watermarks` option). */
export const buildWatermarksCollection = (
	service: VideoService,
	options: ResolvedWatermarks,
	enabled: boolean,
): CollectionConfig => {
	const videos = service.collectionSlug
	const { imageCollection } = options

	// Managing takes unrestricted `update` access to videos; uploaders read.
	const manage: Access = async ({ req }) =>
		(await resolveCollectionAccess({ collectionSlug: videos, operation: 'update', req })) === true
	const read: Access = async ({ req }) =>
		(await resolveCollectionAccess({ collectionSlug: videos, operation: 'create', req })) !==
			false ||
		(await resolveCollectionAccess({ collectionSlug: videos, operation: 'update', req })) !== false

	const validateUrl = (
		value: unknown,
		{ req, siblingData }: { req?: { t?: unknown }; siblingData?: Partial<WatermarkDoc> },
	) => {
		const ok = value
			? typeof value === 'string' && /^https?:\/\/\S+$/.test(value)
			: Boolean(imageCollection && siblingData?.image)
		return (
			ok ||
			translate(req?.t as LooseT | undefined, 'payload-video-streaming:watermarkValidateImage')
		)
	}

	const beforeChange: CollectionBeforeChangeHook = async ({
		data,
		operation,
		originalDoc,
		req,
	}) => {
		if ((operation !== 'create' && operation !== 'update') || !data) {
			return data
		}
		const next = {
			...(originalDoc as Partial<WatermarkDoc> | undefined),
			...data,
		} as Partial<WatermarkDoc>
		const fromImage =
			imageCollection && next.image ? await resolveImageUrl(imageCollection, next.image, req) : null
		next.imageUrl = fromImage ?? next.url ?? null
		// Collection hooks run before field validation.
		if (!next.imageUrl || !/^https?:\/\/\S+$/.test(next.imageUrl)) {
			throw httpError(
				400,
				translate(req.t as LooseT | undefined, 'payload-video-streaming:watermarkValidateImage'),
			)
		}
		// Made on save, so a provider's refusal (e.g. a JPEG for Cloudflare) shows up here.
		return {
			...data,
			imageUrl: next.imageUrl,
			profiles: enabled ? await ensureWatermarkProfiles(service, next, req) : next.profiles,
		}
	}

	const afterChange: CollectionAfterChangeHook = async ({ doc, previousDoc, req }) => {
		await deleteProfiles(
			service,
			(previousDoc as undefined | WatermarkDoc)?.profiles,
			req,
			(doc as WatermarkDoc).profiles,
		)
		return doc
	}

	const afterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
		await deleteProfiles(service, (doc as WatermarkDoc).profiles, req)
		return doc
	}

	type Key = Parameters<typeof l>[0]
	const percent = (
		name: string,
		label: Key,
		defaultValue: number,
		min: number,
		max: number,
		description?: Key,
	): Field => ({
		name,
		type: 'number',
		admin: { description: description && l(description) },
		defaultValue,
		label: l(label),
		max,
		min,
		required: true,
	})

	const fields: Field[] = [
		{
			name: 'name',
			type: 'text',
			index: true,
			label: l('payload-video-streaming:watermarkFieldName'),
			required: true,
			unique: true,
		},
		...(imageCollection
			? ([
					{
						name: 'image',
						type: 'upload',
						admin: { description: l('payload-video-streaming:watermarkDescImage') },
						label: l('payload-video-streaming:watermarkFieldImage'),
						relationTo: imageCollection,
					},
				] as Field[])
			: []),
		{
			name: 'url',
			type: 'text',
			admin: {
				...(imageCollection
					? { condition: (_: unknown, siblingData: Partial<WatermarkDoc>) => !siblingData?.image }
					: {}),
				description: l(
					imageCollection
						? 'payload-video-streaming:watermarkDescUrl'
						: 'payload-video-streaming:watermarkDescImage',
				),
				placeholder: 'https://example.com/logo.png',
			},
			label: l('payload-video-streaming:watermarkFieldUrl'),
			validate: validateUrl as never,
		},
		{
			name: 'position',
			type: 'select',
			defaultValue: 'top-right',
			label: l('payload-video-streaming:watermarkFieldPosition'),
			options: WATERMARK_POSITIONS.map((value) => ({ label: l(POSITION_LABELS[value]), value })),
			required: true,
		},
		{
			type: 'row',
			fields: [
				percent(
					'margin',
					'payload-video-streaming:watermarkFieldMargin',
					5,
					0,
					50,
					'payload-video-streaming:watermarkDescMargin',
				),
				percent(
					'scale',
					'payload-video-streaming:watermarkFieldScale',
					15,
					1,
					100,
					'payload-video-streaming:watermarkDescScale',
				),
				percent('opacity', 'payload-video-streaming:watermarkFieldOpacity', 100, 0, 100),
			],
		},
		{ name: 'imageUrl', type: 'text', admin: { hidden: true } },
		{ name: 'profiles', type: 'json', admin: { hidden: true } },
	]

	const collection: CollectionConfig = {
		slug: options.slug,
		access: { create: manage, delete: manage, read, update: manage, ...options.access },
		admin: {
			defaultColumns: ['name', 'position', 'updatedAt'],
			description: l('payload-video-streaming:watermarkCollectionDescription'),
			group: options.adminGroup,
			useAsTitle: 'name',
		},
		fields,
		hooks: enabled
			? { afterChange: [afterChange], afterDelete: [afterDelete], beforeChange: [beforeChange] }
			: {},
		labels: {
			plural: l('payload-video-streaming:watermarkCollectionPlural'),
			singular: l('payload-video-streaming:watermarkCollectionSingular'),
		},
		timestamps: true,
	}
	return options.override ? options.override(collection) : collection
}
