/**
 * @description Deletes every Cloudflare Stream video created by the live test suite
 * (creator=payload-video-streaming-test). Usage: npm run cleanup:live.
 */
import { StreamClient } from '../src/providers/cloudflare/client.js'
import '../test/helpers/env.js'
// When VIDEO_LIVE_DNS_OVER_HTTPS=true
import '../test/helpers/dns-over-https.js'

const main = async () => {
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
	const apiToken = process.env.CLOUDFLARE_STREAM_API_TOKEN
	if (accountId === undefined || accountId === '' || apiToken === undefined || apiToken === '') {
		console.error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_API_TOKEN are required')
		process.exit(1)
	}
	const client = new StreamClient({ accountId, apiToken })
	const videos = await client.listVideos({ creator: 'payload-video-streaming-test', limit: 1000 })
	for (const video of videos) {
		await client.deleteVideo(video.uid)
		const name = video.meta?.name
		console.log(`deleted ${video.uid} (${typeof name === 'string' ? name : ''})`)
	}
	console.log(`done – ${videos.length} test video(s) removed`)
}

main().catch((error: unknown) => {
	console.error(error)
	process.exit(1)
})
