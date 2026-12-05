/* eslint-disable no-console -- example scripts print their results */
/**
 * @description One-off account setup with the framework-agnostic client (no Payload needed):
 *
 * - Create a signing key for self-signed playback tokens,
 * - Optionally register the account's webhook (Cloudflare allows ONE webhook URL per account – this
 *   replaces any existing one).
 *
 *   npx tsx examples/server-scripts/setup-cloudflare.ts npx tsx
 *   examples/server-scripts/setup-cloudflare.ts
 *   https://www.example.com/api/videos/webhook/cloudflare
 *
 * Store the printed values in your secret manager / .env – they're only shown once.
 */
import { StreamClient } from 'payload-video-streaming/cloudflare'

const client = new StreamClient({
	accountId: process.env.CLOUDFLARE_ACCOUNT_ID!,
	apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN!,
})

const key = await client.createSigningKey()
console.log(`CLOUDFLARE_STREAM_SIGNING_KEY_ID=${key.id}`)
console.log(`CLOUDFLARE_STREAM_SIGNING_KEY_PEM=${key.pem}`) // base64 PEM, accepted as-is by the plugin

const webhookUrl = process.argv[2]
if (webhookUrl) {
	const existing = await client.getWebhook()
	if (existing?.notificationUrl && existing.notificationUrl !== webhookUrl) {
		console.warn(`Replacing the existing webhook ${existing.notificationUrl}`)
	}
	const webhook = await client.setWebhook(webhookUrl)
	console.log(`CLOUDFLARE_STREAM_WEBHOOK_SECRET=${webhook.secret}`)
}
