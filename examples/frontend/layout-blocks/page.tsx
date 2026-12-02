/**
 * Renders a layout builder (a `blocks` field) that includes video blocks. Server Component; the
 * video blocks need no client-side JavaScript with the provider's player.
 */
import config from '@payload-config'
import { notFound } from 'next/navigation.js'
import { getPayload } from 'payload'
import { VideoBlock } from 'payload-video-streaming/react'

type LayoutBlock = { blockType: string; id?: string } & Record<string, unknown>

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const payload = await getPayload({ config })
  const page = (await payload.findByID({ id, collection: 'pages' as never, depth: 1, overrideAccess: false }).catch(() => null)) as null | {
    layout?: LayoutBlock[]
    title: string
  }
  if (!page) {
    return notFound()
  }

  return (
    <main>
      <h1>{page.title}</h1>
      {page.layout?.map((block, i) => {
        switch (block.blockType) {
          case 'video':
            // Applies the editor's settings (autoplay, loop, start time, aspect ratio…) and caption.
            return <VideoBlock block={block} key={block.id ?? i} />
          default:
            return null // …your other blocks
        }
      })}
    </main>
  )
}
