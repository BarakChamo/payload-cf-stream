import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout } from 'node:timers/promises'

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

/** @description Polls with syncPending (or rely on a webhook / the scheduled task in a real app). */
const waitUntilSettled = async (
	payload: Awaited<ReturnType<typeof getPayload>>,
	ids: (number | string)[],
) => {
	const stream = getVideo(payload)
	for (let i = 0; i < 60; i += 1) {
		await stream.syncPending()
		const docs = await Promise.all(
			ids.map(async (id) => payload.findByID({ id, collection: 'videos', overrideAccess: true })),
		)
		if (docs.every((d) => d.status === 'ready' || d.status === 'error')) {
			return
		}
		await setTimeout(5000)
	}
}

const main = async () => {
	const [file = '', url = ''] = process.argv.slice(2)
	if (file === '' || url === '') {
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
	await waitUntilSettled(payload, [uploaded.id, imported.id])

	// The current document, refreshed from the provider once more.
	const doc = await stream.sync(uploaded.id)
	const playback = await stream.getPlayback(doc)
	payload.logger.info(`HLS: ${playback.urls?.hls}`)
	await payload.destroy()
}

// Like top-level await: an error rejects main(), and Node prints it and exits non-zero.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- node/no-top-level-await rules out the alternative for this CLI entry point
void main()
