/**
 * @description Deletes every Bunny Stream video created by the live test suite (titled
 * "payload-video-streaming live: …"). Usage: npm run cleanup:live:bunny.
 */
import { BunnyStreamClient } from '../src/providers/bunny/client.js'
import '../test/helpers/env.js'
// When VIDEO_LIVE_DNS_OVER_HTTPS=true
import '../test/helpers/dns-over-https.js'

const main = async () => {
	const libraryId = process.env.BUNNY_STREAM_LIBRARY_ID
	const apiKey = process.env.BUNNY_STREAM_API_KEY
	if (libraryId === undefined || libraryId === '' || apiKey === undefined || apiKey === '') {
		console.error('BUNNY_STREAM_LIBRARY_ID and BUNNY_STREAM_API_KEY are required')
		process.exit(1)
	}
	const client = new BunnyStreamClient({ apiKey, libraryId })
	let removed = 0
	for (const search of ['payload-video-streaming live', 'pvs-import-']) {
		const { items = [] } = await client.listVideos({ itemsPerPage: 1000, search })
		for (const video of items ?? []) {
			await client.deleteVideo(video.guid)
			removed += 1
			console.log(`deleted ${video.guid} (${video.title})`)
		}
	}
	console.log(`done – ${removed} test video(s) removed`)
}

main().catch((error: unknown) => {
	console.error(error)
	process.exit(1)
})
