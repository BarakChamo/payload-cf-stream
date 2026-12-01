/**
 * Bring an existing Cloudflare Stream library into Payload: creates a document for every video that
 * isn't tracked yet. Safe to re-run (existing documents are skipped, nothing is deleted).
 *
 *   npx tsx examples/server-scripts/adopt-existing.ts            # all videos
 *   npx tsx examples/server-scripts/adopt-existing.ts marketing  # only videos with creator=marketing
 */
import config from '@payload-config'
import { getPayload } from 'payload'
import { getCFStream } from 'payload-cf-stream'

const creator = process.argv[2]
const payload = await getPayload({ config })

const { created, skipped } = await getCFStream(payload).adoptExisting({ creator })
payload.logger.info(`Adopted ${created} video(s); ${skipped} already tracked.`)

await payload.destroy()
