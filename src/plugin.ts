import type { CollectionConfig, Config, Plugin } from 'payload'
import { deepMergeSimple } from 'payload/shared'

import { videoBlock } from './blocks.js'
import { buildVideosCollection } from './collection.js'
import { resolveOptions } from './options.js'
import { withEmbeddedReads } from './plugin/embeddedReads.js'
import { addAutoRun, addCleanupOrphansTask, addSyncPendingTask } from './plugin/tasks.js'
import { SERVICE_KEY, VideoService } from './service.js'
import { translations } from './translations/index.js'
import type { ResolvedVideoOptions, VideoPluginOptions } from './types.js'
import { isNonEmptyString, isTruthy } from './utils/guards.js'
import { buildWatermarksCollection } from './watermarks.js'

export { EMBEDDED_VIDEO_FIELDS } from './plugin/embeddedReads.js'

/**
 * @description Adds the plugin's admin strings to `i18n.translations`. The config's own translations are merged
 * over them, so users can override strings or add languages.
 */
export const withTranslations = (i18n: Config['i18n']): NonNullable<Config['i18n']> => ({
	...i18n,
	translations: deepMergeSimple<NonNullable<Config['i18n']>['translations']>(
		translations,
		i18n?.translations ?? {},
	),
})

const PKG = '[payload-video-streaming]'

/** @description The videos collection with the user's access, override and embedded reads applied. */
const videosCollection = (
	service: VideoService,
	pluginOptions: VideoPluginOptions,
	options: ResolvedVideoOptions,
	enabled: boolean,
): CollectionConfig => {
	let collection = buildVideosCollection(service, enabled)
	if (pluginOptions.collection?.access) {
		collection = {
			...collection,
			access: { ...collection.access, ...pluginOptions.collection.access },
		}
	}
	if (pluginOptions.collection?.override) {
		collection = pluginOptions.collection.override(collection)
	}
	if (enabled && options.playback.embedded) {
		collection = withEmbeddedReads(collection, options)
	}
	return collection
}

/** @description Adds the videos (and watermarks) collections, rejecting slug clashes. */
const addCollections = (
	config: Config,
	service: VideoService,
	pluginOptions: VideoPluginOptions,
	options: ResolvedVideoOptions,
	enabled: boolean,
): void => {
	const collections = [...(config.collections ?? [])]
	if (collections.some((c) => c.slug === options.collectionSlug)) {
		throw new Error(
			`${PKG} a collection with slug "${options.collectionSlug}" already exists. Set \`collection.slug\` to use a different slug.`,
		)
	}
	collections.push(videosCollection(service, pluginOptions, options, enabled))
	// Registered even when disabled, like the videos collection: it's part of the schema.
	const { watermarks } = options
	if (watermarks) {
		if (collections.some((c) => c.slug === watermarks.slug)) {
			throw new Error(
				`${PKG} a collection with slug "${watermarks.slug}" already exists. Set \`watermarks.slug\` to use a different slug.`,
			)
		}
		collections.push(buildWatermarksCollection(service, watermarks, enabled))
	}
	config.collections = collections
}

/** @description Adds the video block to `config.blocks` when `videoBlock` is set. */
const addVideoBlock = (
	config: Config,
	pluginOptions: VideoPluginOptions,
	options: ResolvedVideoOptions,
): void => {
	if (!isTruthy(pluginOptions.videoBlock)) {
		return
	}
	const block = videoBlock({
		...(pluginOptions.videoBlock === true ? {} : pluginOptions.videoBlock),
		collectionSlug: options.collectionSlug,
	})
	if ((config.blocks ?? []).some((b) => b.slug === block.slug)) {
		throw new Error(
			`${PKG} a block with slug "${block.slug}" already exists in \`config.blocks\`. Set \`videoBlock.slug\` to use a different slug.`,
		)
	}
	config.blocks = [...(config.blocks ?? []), block]
}

/**
 * @description Checks, when Payload starts (once every plugin has added its collections), that
 * `audioTracks.sourceCollection` is an upload collection.
 */
const checkSourceCollectionOnInit = (config: Config, sourceCollection: string): void => {
	const onInit = config.onInit
	config.onInit = async (payload) => {
		const sourceConfig = (
			payload.collections as Record<string, { config: { upload?: unknown } } | undefined>
		)[sourceCollection]
		if (!isTruthy(sourceConfig?.config.upload)) {
			throw new Error(
				`${PKG} \`audioTracks.sourceCollection\` must be an upload collection, but "${sourceCollection}" isn't one`,
			)
		}
		await onInit?.(payload)
	}
}

/**
 * @description Video streaming for Payload CMS (v3 and v4).
 *
 * Adds a videos collection whose documents are backed by a video provider (Cloudflare Stream, …),
 * with browser-direct (and resumable) uploads, playback URLs, signed tokens, webhooks, captions and
 * downloads.
 */
export const videoPlugin =
	(pluginOptions: VideoPluginOptions): Plugin =>
	(incomingConfig: Config): Config => {
		const options = resolveOptions(pluginOptions, { adminUserSlug: incomingConfig.admin?.user })
		const enabled = !isTruthy(pluginOptions.disabled)
		const service = new VideoService(options)

		const config: Config = { ...incomingConfig, i18n: withTranslations(incomingConfig.i18n) }
		addCollections(config, service, pluginOptions, options, enabled)
		addVideoBlock(config, pluginOptions, options)

		if (enabled) {
			config.custom = { ...config.custom, [SERVICE_KEY]: service }
		}

		const task = options.syncPendingTask
		if (task) {
			addSyncPendingTask(config, service, task, enabled)
		}
		const orphanTask = options.orphans.task
		if (orphanTask) {
			addCleanupOrphansTask(config, service, orphanTask, enabled)
		}
		addAutoRun(config, [task, orphanTask], enabled)

		const sourceCollection = options.audioTracks.sourceCollection
		if (enabled && isNonEmptyString(sourceCollection)) {
			checkSourceCollectionOnInit(config, sourceCollection)
		}

		return config
	}
