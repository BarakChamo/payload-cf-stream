/**
 * @description Validation and defaults for the member-upload, upload, watermark, hooks and audio
 * sections of the plugin options (see `../options.ts`).
 */
import type { ResolvedVideoOptions, ResolvedWatermarks, VideoPluginOptions } from '../types.js'
import { DEFAULT_WATERMARKS_SLUG } from '../types.js'
import { isTruthy, nonEmpty } from '../utils/guards.js'
import { fail, FIELD_NAME_RE, SLUG_RE } from './shared.js'

interface AdminUserArgs {
	req: { user?: null | { collection?: string } }
}

/** @description Checks `ownership` and `moderation` and fills their defaults. */
export const resolveMembers = (
	options: VideoPluginOptions,
	adminUserSlug: string,
): Pick<ResolvedVideoOptions, 'moderation' | 'ownership'> => {
	const isAdminUser = ({ req }: AdminUserArgs) => {
		const { user } = req
		if (user === undefined || user === null) {
			return false
		}
		const collection = nonEmpty(user.collection)
		return collection === undefined || collection === adminUserSlug
	}

	const ownershipOption = options.ownership
	const ownershipConfig = typeof ownershipOption === 'object' ? ownershipOption : {}
	const ownership: ResolvedVideoOptions['ownership'] = isTruthy(ownershipOption)
		? {
				canAssign: ownershipConfig.canAssign ?? (() => false),
				field: ownershipConfig.field ?? 'owner',
				relationTo: ownershipConfig.relationTo ?? adminUserSlug,
			}
		: undefined

	const moderationOption = options.moderation
	const moderationConfig = typeof moderationOption === 'object' ? moderationOption : {}
	const moderation: ResolvedVideoOptions['moderation'] = isTruthy(moderationOption)
		? {
				canModerate: moderationConfig.canModerate ?? isAdminUser,
				defaultStatus:
					moderationConfig.defaultStatus ??
					(({ canModerate }) => (canModerate ? 'approved' : 'pending')),
				field: moderationConfig.field ?? 'moderation',
			}
		: undefined

	for (const [name, field] of [
		['ownership.field', ownership?.field],
		['moderation.field', moderation?.field],
	] as const) {
		if (field !== undefined && !FIELD_NAME_RE.test(field)) {
			fail(`\`${name}\` must be a plain field name, got "${field}"`)
		}
	}
	if (ownership && moderation && ownership.field === moderation.field) {
		fail('`ownership.field` and `moderation.field` must differ')
	}
	return { moderation, ownership }
}

/** @description Checks `upload` and fills its defaults. */
export const resolveUpload = (
	options: VideoPluginOptions,
	thumbnailTime: number | undefined,
): ResolvedVideoOptions['upload'] => {
	const { allowedTypes, maxDurationSeconds, maxFileSize, validate } = options.upload ?? {}
	if (maxFileSize !== undefined && !(Number.isFinite(maxFileSize) && maxFileSize > 0)) {
		fail('`upload.maxFileSize` must be a positive number of bytes')
	}
	if (
		maxDurationSeconds !== undefined &&
		!(Number.isFinite(maxDurationSeconds) && maxDurationSeconds > 0)
	) {
		fail('`upload.maxDurationSeconds` must be a positive number of seconds')
	}
	if (
		allowedTypes !== undefined &&
		(!Array.isArray(allowedTypes) || allowedTypes.some((t) => typeof t !== 'string' || !t.trim()))
	) {
		fail(
			'`upload.allowedTypes` must be a list of MIME types (`video/mp4`, `video/*`) or extensions (`.mp4`)',
		)
	}
	if (validate !== undefined && typeof validate !== 'function') {
		fail('`upload.validate` must be a function')
	}
	return {
		allowedTypes: allowedTypes?.map((t) => t.trim().toLowerCase()),
		creator: options.upload?.creator,
		maxDurationSeconds,
		maxFileSize,
		signedPlayback: options.upload?.signedPlayback ?? false,
		thumbnailTime,
		validate,
	}
}

type WatermarksConfig = Exclude<NonNullable<VideoPluginOptions['watermarks']>, boolean>

const checkWatermarksConfig = (config: WatermarksConfig, slug: string): string => {
	const watermarksSlug = config.slug ?? DEFAULT_WATERMARKS_SLUG
	if (!SLUG_RE.test(watermarksSlug)) {
		fail(`invalid \`watermarks.slug\` "${watermarksSlug}"`)
	}
	if (watermarksSlug === slug) {
		fail('`watermarks.slug` must differ from the videos collection slug')
	}
	if (
		config.default !== undefined &&
		(typeof config.default !== 'string' || !config.default.trim())
	) {
		fail('`watermarks.default` must be the name of a watermark')
	}
	if (
		config.imageCollection !== undefined &&
		(typeof config.imageCollection !== 'string' || !config.imageCollection)
	) {
		fail('`watermarks.imageCollection` must be the slug of an upload collection')
	}
	if (config.override !== undefined && typeof config.override !== 'function') {
		fail('`watermarks.override` must be a function')
	}
	return watermarksSlug
}

/** @description Checks `watermarks` and fills its defaults. */
export const resolveWatermarks = (
	options: VideoPluginOptions,
	slug: string,
): ResolvedWatermarks | undefined => {
	const watermarksOption = options.watermarks
	if (!isTruthy(watermarksOption)) {
		return undefined
	}
	const config = watermarksOption === true ? {} : watermarksOption
	if (typeof config !== 'object') {
		fail('`watermarks` must be true, false or an object')
	}
	const watermarksSlug = checkWatermarksConfig(config, slug)
	return {
		access: config.access,
		adminGroup: config.adminGroup ?? options.collection?.adminGroup,
		default: config.default?.trim(),
		imageCollection: config.imageCollection ?? nonEmpty(options.poster?.imageCollection),
		override: config.override,
		slug: watermarksSlug,
	}
}

/** @description Checks that every `hooks` entry is a function. */
export const checkHooks = (options: VideoPluginOptions): void => {
	const hooks: [string, unknown][] = Object.entries(options.hooks ?? {})
	for (const [name, hook] of hooks) {
		if (hook !== undefined && typeof hook !== 'function') {
			fail(`\`hooks.${name}\` must be a function`)
		}
	}
}

/** @description Checks `audioTracks` and fills its defaults. */
export const resolveAudioTracks = (
	options: VideoPluginOptions,
): ResolvedVideoOptions['audioTracks'] => {
	const audioOptions = isTruthy(options.audioTracks) ? options.audioTracks : undefined
	const sourceCollection = audioOptions?.sourceCollection
	if (
		sourceCollection !== undefined &&
		(typeof sourceCollection !== 'string' || !SLUG_RE.test(sourceCollection))
	) {
		fail('`audioTracks.sourceCollection` must be the slug of an upload collection, e.g. `media`')
	}
	if (audioOptions?.sourceUrl !== undefined && typeof audioOptions.sourceUrl !== 'function') {
		fail('`audioTracks.sourceUrl` must be a function')
	}
	const collection = nonEmpty(sourceCollection)
	return {
		enabled: options.audioTracks !== false,
		...(collection === undefined ? {} : { sourceCollection: collection }),
		...(audioOptions?.sourceUrl ? { sourceUrl: audioOptions.sourceUrl } : {}),
	}
}
