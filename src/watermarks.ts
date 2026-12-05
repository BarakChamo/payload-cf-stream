import type { Access, CollectionConfig, PayloadRequest } from 'payload'

import type { VideoService } from './service.js'
import { i18nLabel as l, looseT, translate } from './translations/index.js'
import type { ResolvedWatermarks, WatermarkDoc } from './types.js'
import { resolveCollectionAccess } from './utils/access.js'
import { isNonEmptyString, isTruthy } from './utils/guards.js'
import { resolveImageUrl } from './utils/imageUrl.js'
import { IMAGE_URL_RE, watermarkFields } from './watermarks/fields.js'
import { deleteProfiles, ensureWatermarkProfiles, httpError } from './watermarks/profiles.js'

export { findDefaultWatermark, resolveWatermark } from './watermarks/profiles.js'

interface BeforeChangeArgs {
	data?: Partial<WatermarkDoc>
	operation: string
	originalDoc?: Partial<WatermarkDoc>
	req: PayloadRequest
}

/** @description The collection hooks that keep provider profiles in step with the documents. */
const watermarkHooks = (
	service: VideoService,
	imageCollection: string | undefined,
	enabled: boolean,
): CollectionConfig['hooks'] => {
	if (!enabled) {
		return {}
	}
	const beforeChange = async ({ data, operation, originalDoc, req }: BeforeChangeArgs) => {
		if ((operation !== 'create' && operation !== 'update') || !isTruthy(data)) {
			return data
		}
		const next: Partial<WatermarkDoc> = { ...originalDoc, ...data }
		const fromImage =
			isNonEmptyString(imageCollection) && isTruthy(next.image)
				? await resolveImageUrl(imageCollection, next.image, req)
				: null
		next.imageUrl = fromImage ?? next.url ?? null
		// Collection hooks run before field validation.
		if (!isNonEmptyString(next.imageUrl) || !IMAGE_URL_RE.test(next.imageUrl)) {
			throw httpError(
				400,
				translate(looseT(req.t), 'payload-video-streaming:watermarkValidateImage'),
			)
		}
		// Made on save, so a provider's refusal (e.g. a JPEG for Cloudflare) shows up here.
		return {
			...data,
			imageUrl: next.imageUrl,
			profiles: await ensureWatermarkProfiles(service, next, req),
		}
	}

	const afterChange = async ({
		doc,
		previousDoc,
		req,
	}: {
		doc: WatermarkDoc
		previousDoc?: WatermarkDoc
		req: PayloadRequest
	}) => {
		await deleteProfiles(service, previousDoc?.profiles, req, doc.profiles)
		return doc
	}

	const afterDelete = async ({ doc, req }: { doc: WatermarkDoc; req: PayloadRequest }) => {
		await deleteProfiles(service, doc.profiles, req)
		return doc
	}

	return { afterChange: [afterChange], afterDelete: [afterDelete], beforeChange: [beforeChange] }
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

	const collection: CollectionConfig = {
		slug: options.slug,
		access: { create: manage, delete: manage, read, update: manage, ...options.access },
		admin: {
			defaultColumns: ['name', 'position', 'updatedAt'],
			description: l('payload-video-streaming:watermarkCollectionDescription'),
			group: options.adminGroup,
			useAsTitle: 'name',
		},
		fields: watermarkFields(imageCollection),
		hooks: watermarkHooks(service, imageCollection, enabled),
		labels: {
			plural: l('payload-video-streaming:watermarkCollectionPlural'),
			singular: l('payload-video-streaming:watermarkCollectionSingular'),
		},
		timestamps: true,
	}
	return options.override ? options.override(collection) : collection
}
