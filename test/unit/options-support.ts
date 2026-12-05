import type { CollectionConfig, Config, Field, PayloadRequest, Plugin, TaskConfig } from 'payload'

import { videoPlugin } from '../../src/plugin.js'
import type { VideoPluginOptions } from '../../src/types.js'
/**
 * @description Shared setup for the options suites (options-*.test.ts): a base option set with one
 * stub provider, and typed readers for the config `videoPlugin` returns.
 */
import { defined } from '../helpers/defined.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'

/** @description The smallest valid option set: one stub provider. */
export const base = { providers: [new StubProvider()] }

/** @description Applies a plugin, which is expected to transform the config synchronously. */
const applyPlugin = (plugin: Plugin, config: Config): Config => {
	const result = plugin(config)
	if (result instanceof Promise) {
		throw new TypeError('expected the plugin to return the config synchronously')
	}
	return result
}

/**
 * @description `videoPlugin(options)` applied to `config` (passed through as given, so a test can
 * hand it a partial config).
 */
export const pluginConfig = (options: VideoPluginOptions, config: unknown = {}): Config =>
	applyPlugin(videoPlugin(options), typed<Config>(config))

/** @description The collection with `slug`, if the config has one. */
export const findCollection = (config: Config, slug: string): CollectionConfig | undefined =>
	config.collections?.find((c) => c.slug === slug)

/** @description The collection with `slug`, failing the test when it is missing. */
export const collection = (config: Config, slug: string): CollectionConfig =>
	defined(findCollection(config, slug), `collection "${slug}"`)

/** @description The paths of a collection's endpoints (none when it has none or turns them off). */
export const endpointPaths = (c: CollectionConfig | undefined): string[] => {
	const endpoints = c?.endpoints
	return Array.isArray(endpoints) ? endpoints.map((e) => e.path) : []
}

/** @description Names of fields, with the type standing in for unnamed (presentational) ones. */
export const fieldNames = (fields: Field[]): string[] =>
	fields.map((f) => ('name' in f ? f.name : f.type))

/** @description The field named `name`, failing the test when it is missing. */
export const fieldNamed = (fields: Field[], name: string): Field =>
	defined(
		fields.find((f) => 'name' in f && f.name === name),
		`field "${name}"`,
	)

/** @description Slugs of the registered job tasks. */
export const tasksOf = (c: Config): string[] => (c.jobs?.tasks ?? []).map((t) => t.slug)

/** @description The registered job task with `slug`. */
export const taskOf = (c: Config, slug: string): TaskConfig =>
	defined(
		defined(c.jobs, 'config.jobs').tasks?.find((t) => t.slug === slug),
		`task "${slug}"`,
	)

/** @description Access/hook arguments carrying only `req.user`. */
export const reqWithUser = (user: null | object): { req: PayloadRequest } =>
	typed<{ req: PayloadRequest }>({ req: { user } })
