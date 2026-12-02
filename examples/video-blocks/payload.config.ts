/**
 * Video blocks for layout builders and rich text.
 *
 * - `cfStreamVideoBlock()` is an ordinary Payload block: a video relationship, an optional caption and
 *   player settings (autoplay, muted, loop, controls, start time, aspect ratio, default captions).
 * - Use it inline in any blocks field, or register it once with `videoBlock: true` and reference it
 *   by slug. References keep one definition however many fields use it.
 *
 * Render the blocks with `VideoBlock` / `cfStreamJSXConverters` from `payload-cf-stream/react`
 * (see ../frontend/layout-blocks and ../frontend/rich-text).
 */
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig } from 'payload'
import { cfStreamBlockReferences, cfStreamOptionsFromEnv, cfStreamPlugin, cfStreamVideoBlock } from 'payload-cf-stream'

export default buildConfig({
  admin: { user: 'users' },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'pages',
      admin: { useAsTitle: 'title' },
      fields: [
        { name: 'title', type: 'text', required: true },
        {
          // Layout builder: reference the registered block by slug (works on Payload 3 and 4).
          name: 'layout',
          type: 'blocks',
          ...cfStreamBlockReferences('cfStreamVideo'),
        },
        {
          // Rich text: Lexical's BlocksFeature takes slugs too.
          name: 'content',
          type: 'richText',
          editor: lexicalEditor({
            features: ({ defaultFeatures }) => [...defaultFeatures, BlocksFeature({ blocks: ['cfStreamVideo'] as never })],
          }),
        },
        {
          // Or inline, with your own slug and defaults – no registration needed.
          name: 'hero',
          type: 'blocks',
          blocks: [cfStreamVideoBlock({ slug: 'heroVideo', defaults: { autoplay: true, loop: true, muted: true }, interfaceName: 'HeroVideo' })],
          maxRows: 1,
        },
      ],
    },
  ],
  db: sqliteAdapter({ client: { url: process.env.DATABASE_URL || 'file:./video-blocks.db' } }),
  plugins: [
    cfStreamPlugin(
      cfStreamOptionsFromEnv({
        // Registers `cfStreamVideo` in `config.blocks` so fields can reference it by slug.
        videoBlock: true,
      }),
    ),
  ],
  secret: process.env.PAYLOAD_SECRET || '',
})
