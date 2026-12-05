/**
 * @description Deletes every Cloudflare Stream video created by the live test suite
 * (creator=payload-video-streaming-test). Usage: npm run cleanup:live.
 */
import { StreamClient } from '../src/providers/cloudflare/client.js'
import '../test/helpers/env.js'
import '../test/helpers/dns-over-https.js' // When VIDEO_LIVE_DNS_OVER_HTTPS=true

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
const apiToken = process.env.CLOUDFLARE_STREAM_API_TOKEN
if (!accountId || !apiToken) {
	console.error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_API_TOKEN are required')
	process.exit(1)
}
const client = new StreamClient({ accountId, apiToken })
const videos = await client.listVideos({ creator: 'payload-video-streaming-test', limit: 1000 })
for (const video of videos) {
	await client.deleteVideo(video.uid)
	console.log(`deleted ${video.uid} (${String(video.meta?.name ?? '')})`)
}
console.log(`done – ${videos.length} test video(s) removed`)
