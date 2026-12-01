/**
 * Serverless alternative to `jobs.autoRun`: a Next.js route handler called by your host's scheduler
 * (e.g. Vercel Cron, Cloudflare Cron Triggers, GitHub Actions).
 *
 * Place it at `app/api/cron/sync-videos/route.ts` and protect it with a shared secret.
 * (You could also call `POST /api/cf-stream-videos/sync-pending` with an API-key user.)
 */
import config from '@payload-config'
import { getPayload } from 'payload'
import { getCFStream } from 'payload-cf-stream'

export const GET = async (request: Request): Promise<Response> => {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response('Unauthorized', { status: 401 })
  }
  const payload = await getPayload({ config })
  const result = await getCFStream(payload).syncPending({ limit: 100 })
  // → { checked, missing, failed }
  return Response.json(result)
}
