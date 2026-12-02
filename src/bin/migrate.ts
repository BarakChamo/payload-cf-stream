import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { migrateFromCfStream } from '../migrate/cfStream.js'
import { parseMigrateArgs } from './args.js'

/**
 * Loads the app's Payload config (TypeScript via tsx, which Payload already depends on), runs
 * `migrateFromCfStream()` and prints the result. Returns the process exit code.
 */
export const runMigrateCfStream = async (argv: string[]): Promise<number> => {
  const options = parseMigrateArgs(argv)
  const { findConfig, loadEnv } = await import('payload/node')
  loadEnv()
  const configPath = path.resolve(options.config ?? process.env.PAYLOAD_CONFIG_PATH ?? findConfig())
  const configUrl = pathToFileURL(configPath).href
  let loaded: { default?: unknown }
  if (/\.[cm]?tsx?$/.test(configPath)) {
    // Resolve tsx from Payload's own dependencies, so the app needn't install it.
    const fromPayload = createRequire(createRequire(import.meta.url).resolve('payload'))
    const { tsImport } = (await import(pathToFileURL(fromPayload.resolve('tsx/esm/api')).href)) as {
      tsImport: (specifier: string, parent: string) => Promise<{ default?: unknown }>
    }
    loaded = await tsImport(configUrl, import.meta.url)
  } else {
    loaded = (await import(configUrl)) as { default?: unknown }
  }
  const { getPayload } = await import('payload')
  const config = await (loaded.default as Parameters<typeof getPayload>[0]['config'])
  const payload = await getPayload({ config })
  try {
    const result = await migrateFromCfStream({
      dryRun: options.dryRun,
      from: options.from,
      payload,
      provider: options.provider,
      to: options.to,
    })
    console.log(JSON.stringify(result, null, 2))
    return 0
  } catch (err) {
    console.error((err as Error).message)
    return 1
  } finally {
    await payload.destroy().catch(() => undefined)
  }
}
