import type { Config, Plugin } from 'payload'

import type { CFStreamPluginOptions } from './types.js'

import { buildVideosCollection } from './collection.js'
import { resolveOptions } from './options.js'
import { CFStreamService, SERVICE_KEY } from './service.js'

/**
 * Cloudflare Stream plugin for Payload CMS (v3 and v4).
 *
 * Adds a videos collection whose documents are backed by Cloudflare Stream videos, with
 * browser-direct (and resumable) uploads, playback URLs, signed tokens, webhooks, captions and downloads.
 */
export const cfStreamPlugin =
  (pluginOptions: CFStreamPluginOptions): Plugin =>
  (incomingConfig: Config): Config => {
    const options = resolveOptions(pluginOptions)
    const enabled = !pluginOptions.disabled
    const service = new CFStreamService(options)

    const config: Config = { ...incomingConfig }
    const collections = [...(config.collections ?? [])]
    if (collections.some((c) => c.slug === options.collectionSlug)) {
      throw new Error(
        `[payload-cf-stream] a collection with slug "${options.collectionSlug}" already exists. Set \`collection.slug\` to use a different slug.`,
      )
    }

    let collection = buildVideosCollection(service, enabled)
    if (pluginOptions.collection?.override) {
      collection = pluginOptions.collection.override(collection)
    }
    collections.push(collection)
    config.collections = collections

    if (enabled) {
      config.custom = { ...(config.custom ?? {}), [SERVICE_KEY]: service }
    }

    return config
  }
