import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Payload, SanitizedConfig } from 'payload'

import { isRecord } from '../utils/guards.js'

type TsImport = (specifier: string, parent: string) => Promise<unknown>

const hasTsImport = (value: unknown): value is { tsImport: TsImport } =>
	isRecord(value) && typeof value.tsImport === 'function'

/**
 * @description What a config module default-exports: Payload's `buildConfig()` result, or a promise
 * of it.
 */
const isConfigExport = (value: unknown): value is Promise<SanitizedConfig> | SanitizedConfig =>
	isRecord(value)

/**
 * @description Boots Payload from the app's config, the way Payload's own CLI finds it: `--config`,
 * else `PAYLOAD_CONFIG_PATH`, else Payload's usual locations (`findConfig()`), with the app's
 * `.env` loaded (`loadEnv()`). TypeScript configs load through tsx, which Payload already depends
 * on, so the app needn't install it. Works the same on Payload 3 and 4. Call `payload.destroy()`
 * when done.
 */
export const loadPayload = async (configOption?: string): Promise<Payload> => {
	const { findConfig, loadEnv } = await import('payload/node')
	loadEnv()
	// Payload's own CLI sets this: no dev-server hot reload in a one-off process.
	process.env.DISABLE_PAYLOAD_HMR ??= 'true'
	const configPath = path.resolve(configOption ?? process.env.PAYLOAD_CONFIG_PATH ?? findConfig())
	const configUrl = pathToFileURL(configPath).href
	let loaded: unknown
	if (/\.[cm]?tsx?$/u.test(configPath)) {
		// Resolve tsx from Payload's own dependencies.
		const fromPayload = createRequire(createRequire(import.meta.url).resolve('payload'))
		const tsxApi: unknown = await import(pathToFileURL(fromPayload.resolve('tsx/esm/api')).href)
		if (!hasTsImport(tsxApi)) {
			throw new TypeError('tsx/esm/api has no tsImport()')
		}
		loaded = await tsxApi.tsImport(configUrl, import.meta.url)
	} else {
		loaded = await import(configUrl)
	}
	const { getPayload } = await import('payload')
	const config: unknown = await (isRecord(loaded) ? loaded.default : undefined)
	if (!isConfigExport(config)) {
		throw new TypeError(`${configPath} does not default-export a Payload config`)
	}
	return getPayload({ config })
}
