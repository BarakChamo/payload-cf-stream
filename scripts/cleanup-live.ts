/**
 * Deletes every Cloudflare Stream video created by the live test suite (creator=payload-cf-stream-test).
 * Usage: npm run cleanup:live
 */
import { StreamClient } from '../src/cloudflare/client.js'
import '../test/helpers/env.js'

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const apiToken = process.env.CLOUDFLARE_STREAM_API_TOKEN
if (!accountId || !apiToken) {
  console.error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_API_TOKEN are required')
  process.exit(1)
}
const client = new StreamClient({ accountId, apiToken })
const videos = await client.listVideos({ creator: 'payload-cf-stream-test', limit: 1000 })
for (const video of videos) {
  await client.deleteVideo(video.uid)
  console.log(`deleted ${video.uid} (${String(video.meta?.name ?? '')})`)
}
console.log(`done – ${videos.length} test video(s) removed`)
