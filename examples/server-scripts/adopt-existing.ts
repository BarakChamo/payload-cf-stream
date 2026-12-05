/**
 * @description Bring an existing Cloudflare Stream library into Payload: creates a document for every video that
 * isn't tracked yet. Safe to re-run (existing documents are skipped, nothing is deleted).
 *
 * Npx tsx examples/server-scripts/adopt-existing.ts # all videos npx tsx
 * examples/server-scripts/adopt-existing.ts marketing # only videos with creator=marketing.
 */
import config from '@payload-config'
import { getPayload } from 'payload'
import { getVideo } from 'payload-video-streaming'

const main = async () => {
	const creator = process.argv[2]
	const payload = await getPayload({ config })

	const { created, skipped } = await getVideo(payload).adoptExisting({ creator })
	payload.logger.info(`Adopted ${created} video(s); ${skipped} already tracked.`)

	await payload.destroy()
}

// Like top-level await: an error rejects main(), and Node prints it and exits non-zero.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- node/no-top-level-await rules out the alternative for this CLI entry point
void main()
