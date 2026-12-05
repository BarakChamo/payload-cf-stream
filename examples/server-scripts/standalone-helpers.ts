/* eslint-disable no-console -- example scripts print their results */
/**
 * @description The `payload-video-streaming/cloudflare` entry point has no Payload dependency, so
 * you can use it in other services (an edge worker, a separate API, a mobile backend…):
 *
 * - Verify Cloudflare webhooks,
 * - Sign playback tokens locally,
 * - Build playback URLs.
 */
import {
	buildPlaybackUrls,
	signStreamToken,
	verifyWebhookSignature,
	WEBHOOK_SIGNATURE_HEADER,
} from 'payload-video-streaming/cloudflare'
import type { StreamVideo } from 'payload-video-streaming/cloudflare'

const isStreamVideo = (value: unknown): value is StreamVideo =>
	typeof value === 'object' && value !== null && 'uid' in value

/**
 * @description A standard `Request → Response` webhook handler (Next.js route, Hono, Workers, Bun,
 * Deno…).
 */
export const handleStreamWebhook = async (request: Request): Promise<Response> => {
	// Verify the exact bytes Cloudflare signed
	const rawBody = await request.text()
	const result = verifyWebhookSignature({
		header: request.headers.get(WEBHOOK_SIGNATURE_HEADER),
		rawBody,
		secret: process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET ?? '',
		toleranceSeconds: 300,
	})
	if (!result.ok) {
		return new Response(`Invalid signature (${result.reason})`, { status: 401 })
	}
	const video: unknown = JSON.parse(rawBody)
	if (!isStreamVideo(video)) {
		return new Response('Not a Stream video notification', { status: 400 })
	}
	console.log(`Video ${video.uid} is now ${video.status?.state}`)
	return new Response(null, { status: 204 })
}

/** @description Signed URLs for a private video, valid for 10 minutes, only from Germany. */
export const privatePlaybackUrls = (videoUID: string) => {
	const token = signStreamToken({
		accessRules: [
			{ action: 'allow', country: ['DE'], type: 'ip.geoip.country' },
			{ action: 'block', type: 'any' },
		],
		expiresIn: 600,
		keyId: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_ID ?? '',
		pem: process.env.CLOUDFLARE_STREAM_SIGNING_KEY_PEM ?? '',
		videoUID,
	})
	// The token replaces the video id in every URL.
	return buildPlaybackUrls(process.env.CLOUDFLARE_STREAM_CUSTOMER_CODE ?? '', token, {
		iframe: { autoplay: true, muted: true },
	})
}
