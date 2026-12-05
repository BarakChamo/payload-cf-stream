import { readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * @description Server-side usage from a script, job or hook:
 *
 * - Upload a file from disk (on Cloudflare: ≤200MB as one POST, larger via tus automatically),
 * - Import a video by URL (the provider fetches it; Cloudflare needs an origin that supports
 *   HEAD/range requests),
 * - Wait until both are ready without webhooks.
 *
 *   npx tsx examples/server-scripts/upload-and-import.ts ./intro.mp4 https://example.com/trailer.mp4
 */
import config from '@payload-config'
import { getPayload } from 'payload'
import { getVideo } from 'payload-video-streaming'

const [file, url] = process.argv.slice(2)
if (!file || !url) {
	throw new Error('Usage: upload-and-import.ts <file> <url>')
}

const payload = await getPayload({ config })
const stream = getVideo(payload)

const uploaded = await stream.uploadFile({
	data: { title: path.parse(file).name },
	file: await readFile(file),
	filename: path.basename(file),
})
const imported = await stream.importFromUrl({ data: { title: 'Trailer' }, url })
payload.logger.info(
	`Created documents ${uploaded.id} and ${imported.id}; waiting for the provider…`,
)

// Poll with syncPending (or rely on a webhook / the scheduled task in a real app).
for (let i = 0; i < 60; i++) {
	await stream.syncPending()
	const docs = await Promise.all(
		[uploaded.id, imported.id].map(async (id) =>
			payload.findByID({ id, collection: 'videos' as never, overrideAccess: true }),
		),
	)
	if (
		docs.every(
			(d) =>
				(d as { status?: string }).status === 'ready' ||
				(d as { status?: string }).status === 'error',
		)
	) {
		break
	}
	await new Promise((r) => setTimeout(r, 5000))
}

const doc = (await payload.findByID({
	id: uploaded.id,
	collection: 'videos' as never,
	overrideAccess: true,
})) as never
const playback = await stream.getPlayback(doc)
payload.logger.info(`HLS: ${playback.urls?.hls}`)
await payload.destroy()
