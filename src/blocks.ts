import type { Block, Field } from 'payload'

import { cfStreamVideoField } from './fields.js'
import { DEFAULT_VIDEO_BLOCK_SLUG, VIDEO_BLOCK_ASPECT_RATIOS } from './frontend/constants.js'
import { DEFAULT_COLLECTION_SLUG } from './options.js'
import { payloadMajorVersion } from './utils/version.js'

export { DEFAULT_VIDEO_BLOCK_SLUG, VIDEO_BLOCK_ASPECT_RATIOS }

export type CFStreamVideoBlockArgs = {
  /** Slug of the videos collection if you changed it. */
  collectionSlug?: string
  /** Default values for the player settings editors see. */
  defaults?: {
    aspectRatio?: keyof typeof VIDEO_BLOCK_ASPECT_RATIOS
    autoplay?: boolean
    controls?: boolean
    loop?: boolean
    muted?: boolean
  }
  /** Adjust the block's fields, e.g. `(fields) => [...fields, { name: 'theme', type: 'select', … }]`. */
  fields?: (fields: Field[]) => Field[]
  /** TypeScript interface name for generated types. Default `CFStreamVideoBlock`. */
  interfaceName?: string
  labels?: Block['labels']
  /** Block slug. Default `cfStreamVideo`. */
  slug?: string
}

/**
 * A video block for Payload `blocks` fields (layout builders) and the Lexical editor
 * (`BlocksFeature({ blocks: [cfStreamVideoBlock()] })`). Stores the video relationship, an optional
 * caption and player settings. Render it with `VideoBlock` or `cfStreamJSXConverters` from
 * `payload-cf-stream/react`, with Cloudflare's player or any player you like.
 */
export const cfStreamVideoBlock = ({
  slug = DEFAULT_VIDEO_BLOCK_SLUG,
  collectionSlug = DEFAULT_COLLECTION_SLUG,
  defaults = {},
  fields: adjustFields,
  interfaceName = 'CFStreamVideoBlock',
  labels = { plural: 'Videos', singular: 'Video' },
}: CFStreamVideoBlockArgs = {}): Block => {
  const fields: Field[] = [
    cfStreamVideoField({ name: 'video', collectionSlug, label: 'Video', required: true }),
    { name: 'caption', type: 'text', label: 'Caption' },
    {
      type: 'collapsible',
      admin: { initCollapsed: true },
      fields: [
        {
          type: 'row',
          fields: [
            {
              name: 'autoplay',
              type: 'checkbox',
              admin: { description: 'Browsers only autoplay muted videos.' },
              defaultValue: defaults.autoplay ?? false,
            },
            { name: 'muted', type: 'checkbox', defaultValue: defaults.muted ?? false },
            { name: 'loop', type: 'checkbox', defaultValue: defaults.loop ?? false },
            { name: 'controls', type: 'checkbox', defaultValue: defaults.controls ?? true },
          ],
        },
        {
          type: 'row',
          fields: [
            {
              name: 'startTime',
              type: 'number',
              admin: { description: 'Start playback at this many seconds.' },
              label: 'Start time',
              min: 0,
            },
            {
              name: 'aspectRatio',
              type: 'select',
              defaultValue: defaults.aspectRatio ?? 'auto',
              label: 'Aspect ratio',
              options: [
                { label: "Video's own", value: 'auto' },
                { label: '16:9', value: 'landscape' },
                { label: '9:16', value: 'portrait' },
                { label: '4:3', value: 'standard' },
                { label: '1:1', value: 'square' },
              ],
            },
            {
              name: 'defaultTextTrack',
              type: 'text',
              admin: { description: 'Caption language to show by default, e.g. "en".' },
              label: 'Default captions',
            },
          ],
        },
      ],
      label: 'Player settings',
    },
  ]
  return {
    slug,
    admin: {
      components: {
        Label: { clientProps: { collectionSlug }, path: 'payload-cf-stream/client#VideoBlockLabel' },
      },
    },
    fields: adjustFields ? adjustFields(fields) : fields,
    interfaceName,
    labels,
  } as Block
}

/**
 * Field props that reference blocks registered in `config.blocks` by slug, in the shape the installed
 * Payload version expects (`blockReferences` on Payload 3, `blocks` on Payload 4):
 *
 * ```ts
 * { name: 'layout', type: 'blocks', ...cfStreamBlockReferences('cfStreamVideo', 'hero') }
 * ```
 *
 * Lexical's `BlocksFeature({ blocks: ['cfStreamVideo'] })` accepts slugs directly on both versions.
 */
export const cfStreamBlockReferences = (...slugs: string[]): { blocks: Block[] } =>
  // Typed as `Block[]` so the result spreads into any blocks field, whether or not the slugs are in
  // your generated types yet; Payload resolves the references at runtime.
  (payloadMajorVersion() === 3 ? { blockReferences: slugs, blocks: [] } : { blocks: slugs }) as unknown as { blocks: Block[] }
