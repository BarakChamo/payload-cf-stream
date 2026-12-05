import type { VideoProvider } from './core/provider.js'
import { ProviderRegistry } from './core/registry.js'
import {
	checkHooks,
	resolveAudioTracks,
	resolveMembers,
	resolveUpload,
	resolveWatermarks,
} from './options/members.js'
import {
	resolveCoverDuration,
	resolveOrphans,
	resolveStats,
	resolveSyncPendingTask,
	resolveThumbnailTime,
	resolveTokenLifetime,
} from './options/sections.js'
import { fail, SLUG_RE } from './options/shared.js'
import type { ResolvedVideoOptions, VideoPluginOptions } from './types.js'
import { isRecord, isTruthy, nonEmpty, optional } from './utils/guards.js'

export const DEFAULT_COLLECTION_SLUG = 'videos'

/** @description `providers`, checked to be an array (JS callers may pass anything). */
const checkedProviders = (options: VideoPluginOptions): VideoProvider[] => {
	const raw: unknown = options
	if (!isRecord(raw)) {
		fail('options are required')
	}
	const providers = optional(options.providers) ?? []
	if (!Array.isArray(providers)) {
		fail('`providers` must be an array, e.g. `providers: [cloudflareStream({ … })]`')
	}
	return providers
}

/**
 * @description Validates every provider, duplicate ids and `defaultProvider` (the registry's
 * constructor throws on each), and resolves the registry.
 */
const validateProviders = (options: VideoPluginOptions, providers: VideoProvider[]) => {
	if (!isTruthy(options.disabled) && providers.length === 0) {
		fail(
			'`providers` is required: pass at least one provider, e.g. `providers: [cloudflareStream({ … })]` from ' +
				'"payload-video-streaming/cloudflare". Pass `disabled: true` to turn the plugin off.',
		)
	}
	return new ProviderRegistry(providers, options.defaultProvider)
}

/**
 * @description Validates options and fills defaults. Throws descriptive errors for
 * misconfiguration.
 *
 * @param context.adminUserSlug The config's `admin.user`, the default owner and moderator
 *   collection.
 */
export const resolveOptions = (
	options: VideoPluginOptions,
	context: { adminUserSlug?: string } = {},
): ResolvedVideoOptions => {
	const providers = checkedProviders(options)
	const stats = resolveStats(options, providers)
	validateProviders(options, providers)

	const slug = options.collection?.slug ?? DEFAULT_COLLECTION_SLUG
	if (!SLUG_RE.test(slug)) {
		fail(`invalid collection slug "${slug}"`)
	}

	const { expiresIn, maxTokenTtlSeconds } = resolveTokenLifetime(options, providers)
	const thumbnailTime = resolveThumbnailTime(options)
	const coverDuration = resolveCoverDuration(options)
	const syncPendingTask = resolveSyncPendingTask(options)
	const orphans = resolveOrphans(options)
	const { moderation, ownership } = resolveMembers(
		options,
		nonEmpty(context.adminUserSlug) ?? 'users',
	)
	const upload = resolveUpload(options, thumbnailTime)
	const watermarks = resolveWatermarks(options, slug)
	checkHooks(options)
	const audioTracks = resolveAudioTracks(options)

	return {
		access: options.access ?? {},
		audioTracks,
		collection: options.collection,
		collectionSlug: slug,
		defaultProvider: options.defaultProvider,
		deleteFromProvider: options.deleteFromProvider ?? true,
		hooks: options.hooks ?? {},
		poster: { imageCollection: nonEmpty(options.poster?.imageCollection) },
		stats,
		moderation,
		orphans,
		ownership,
		playback: {
			coverDuration,
			expiresIn,
			maxTokenTtlSeconds,
			embedded: options.playback?.embedded ?? true,
			embeddedFields: options.playback?.embeddedFields ?? [],
			populateOnRead: options.playback?.populateOnRead ?? true,
		},
		providers,
		syncPendingTask,
		upload,
		watermarks,
	}
}
