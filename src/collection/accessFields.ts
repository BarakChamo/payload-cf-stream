import type { Field, PayloadRequest } from 'payload'

import type { ProviderCapabilities } from '../core/provider.js'
import { hasText } from '../endpoints/shared.js'
import type { VideoService } from '../service.js'
import { i18nLabel as l } from '../translations/index.js'
import type { ResolvedModeration, ResolvedOwnership, VideoDoc } from '../types.js'
import { isTruthy, slugOf, textOf } from '../utils/guards.js'

/** @description The arguments the plugin's field hooks read (Payload passes more). */
interface FieldHookInput {
	data?: Partial<Record<string, unknown>>
	operation?: string
	originalDoc?: Partial<Record<string, unknown>>
	req: PayloadRequest
	value?: unknown
}

/**
 * @description `provider:assetId`, unique, so the same asset can't be tracked twice (works on every
 * database adapter).
 */
export const assetKeyHook = ({ data, originalDoc, value }: FieldHookInput): unknown => {
	const doc = { ...originalDoc, ...data }
	return isTruthy(doc.provider) && isTruthy(doc.assetId)
		? `${textOf(doc.provider)}:${textOf(doc.assetId)}`
		: value
}

/**
 * @description What the provider of a document supports, for fields that only some providers can
 * edit. Unknown or unconfigured providers (and calls without a document) count as supporting
 * everything.
 */
export const supports =
	(service: VideoService, check: (caps: ProviderCapabilities) => boolean) =>
	(doc: null | Partial<VideoDoc> | undefined): boolean => {
		const id = doc?.provider ?? service.providers.defaultId
		return (
			!hasText(id) || !service.providers.has(id) || check(service.providers.get(id).capabilities)
		)
	}

export const ownerField = (ownership: ResolvedOwnership): Field => {
	/**
	 * @description Set from the uploader on create; only `canAssign` users (or server code without a
	 * user) change it.
	 */
	const hook = async ({ operation, originalDoc, req, value }: FieldHookInput): Promise<unknown> => {
		if (operation !== 'create' && operation !== 'update') {
			return value
		}
		const { user } = req
		if (!user) {
			return value ?? (operation === 'update' ? originalDoc?.[ownership.field] : null) ?? null
		}
		const canAssign = await ownership.canAssign({ req })
		if (operation === 'update') {
			return canAssign ? value : (originalDoc?.[ownership.field] ?? null)
		}
		if (canAssign && value !== undefined && value !== null && value !== '') {
			return value
		}
		return !hasText(user.collection) || user.collection === ownership.relationTo ? user.id : null
	}
	return {
		name: ownership.field,
		type: 'relationship',
		access: { update: async ({ req }) => !req.user || ownership.canAssign({ req }) },
		admin: { description: l('payload-video-streaming:descOwner'), position: 'sidebar' },
		hooks: { beforeChange: [hook] },
		index: true,
		// A renamed field keeps Payload's label from its name.
		...(ownership.field === 'owner' ? { label: l('payload-video-streaming:fieldOwner') } : {}),
		relationTo: slugOf(ownership.relationTo),
	}
}

export const moderationField = (moderation: ResolvedModeration): Field => {
	/**
	 * @description New videos get `defaultStatus`; only moderators (or server code without a user)
	 * change it.
	 */
	const hook = async ({ operation, originalDoc, req, value }: FieldHookInput): Promise<unknown> => {
		if (operation !== 'create' && operation !== 'update') {
			return value
		}
		const canModerate = !req.user || (await moderation.canModerate({ req }))
		const previous = originalDoc?.[moderation.field]
		if (operation === 'update') {
			return canModerate ? (value ?? previous ?? null) : (previous ?? null)
		}
		return canModerate && isTruthy(value) ? value : moderation.defaultStatus({ canModerate, req })
	}
	return {
		name: moderation.field,
		type: 'select',
		access: { update: async ({ req }) => !req.user || moderation.canModerate({ req }) },
		admin: { description: l('payload-video-streaming:descModeration'), position: 'sidebar' },
		hooks: { beforeChange: [hook] },
		index: true,
		...(moderation.field === 'moderation'
			? { label: l('payload-video-streaming:fieldModeration') }
			: {}),
		options: [
			{ label: l('payload-video-streaming:moderationPending'), value: 'pending' },
			{ label: l('payload-video-streaming:moderationApproved'), value: 'approved' },
			{ label: l('payload-video-streaming:moderationRejected'), value: 'rejected' },
		],
	}
}
