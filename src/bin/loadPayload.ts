import type { Payload } from 'payload'

import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Boots Payload from the app's config, the way Payload's own CLI finds it: `--config`, else
 * `PAYLOAD_CONFIG_PATH`, else Payload's usual locations (`findConfig()`), with the app's `.env` loaded
 * (`loadEnv()`). TypeScript configs load through tsx, which Payload already depends on, so the app
 * needn't install it. Works the same on Payload 3 and 4. Call `payload.destroy()` when done.
 */
export const loadPayload = async (configOption?: string): Promise<Payload> => {
  const { findConfig, loadEnv } = await import('payload/node')
  loadEnv()
  // Payload's own CLI sets this: no dev-server hot reload in a one-off process.
  process.env.DISABLE_PAYLOAD_HMR ??= 'true'
  const configPath = path.resolve(configOption ?? process.env.PAYLOAD_CONFIG_PATH ?? findConfig())
  const configUrl = pathToFileURL(configPath).href
  let loaded: { default?: unknown }
  if (/\.[cm]?tsx?$/.test(configPath)) {
    // Resolve tsx from Payload's own dependencies.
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
  return getPayload({ config })
}
