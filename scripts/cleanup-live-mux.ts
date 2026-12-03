/**
 * Deletes every Mux asset created by the live test suite (meta.creator_id=payload-video-streaming-test).
 * Usage: npm run cleanup:live:mux
 */
import { MuxClient } from '../src/providers/mux/client.js'
import '../test/helpers/env.js'
import '../test/helpers/dns-over-https.js' // when VIDEO_LIVE_DNS_OVER_HTTPS=true

const tokenId = process.env.MUX_TOKEN_ID
const tokenSecret = process.env.MUX_TOKEN_SECRET
if (!tokenId || !tokenSecret) {
  console.error('MUX_TOKEN_ID and MUX_TOKEN_SECRET are required')
  process.exit(1)
}
const client = new MuxClient({ tokenId, tokenSecret })
let cursor: string | undefined
let removed = 0
do {
  const page = await client.listAssets({ cursor, limit: 100 })
  for (const asset of page.data) {
    if (asset.meta?.creator_id === 'payload-video-streaming-test') {
      await client.deleteAsset(asset.id)
      removed++
      console.log(`deleted ${asset.id} (${asset.meta.title ?? ''})`)
    }
  }
  cursor = page.next_cursor || undefined
} while (cursor)
console.log(`done – ${removed} test asset(s) removed`)
