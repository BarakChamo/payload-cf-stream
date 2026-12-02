/**
 * Renders Lexical rich text with embedded video blocks (`BlocksFeature({ blocks: ['cfStreamVideo'] })`).
 * `cfStreamJSXConverters()` maps the block to `VideoBlock`; pass `player` to use your own player.
 */
import config from '@payload-config'
import { type JSXConvertersFunction, RichText } from '@payloadcms/richtext-lexical/react'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { cfStreamJSXConverters } from 'payload-cf-stream/react'

const converters: JSXConvertersFunction = ({ defaultConverters }) => ({
  ...defaultConverters,
  blocks: {
    ...defaultConverters.blocks,
    ...cfStreamJSXConverters().blocks,
  },
})

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const payload = await getPayload({ config })
  // Lexical populates relationships inside blocks within the editor's `maxDepth`; depth 1 is enough.
  const page = (await payload.findByID({ id, collection: 'pages' as never, depth: 1, overrideAccess: false }).catch(() => null)) as null | {
    content?: Parameters<typeof RichText>[0]['data']
    title: string
  }
  if (!page) {
    return notFound()
  }

  return (
    <article>
      <h1>{page.title}</h1>
      {page.content ? <RichText converters={converters} data={page.content} /> : null}
    </article>
  )
}
