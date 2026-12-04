/**
 * Hosts ./ClientOnlyVideo.tsx in this Next.js app; in a client-only app, render the component
 * directly. The video is fetched in the browser by id.
 */
import { ClientOnlyVideo } from './ClientOnlyVideo.js'

export default async function ClientSidePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <main>
      <h1>Client-side player</h1>
      <ClientOnlyVideo id={id} />
    </main>
  )
}
