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

const main = async () => {
	const client = new StreamClient({
		accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? '',
		apiToken: process.env.CLOUDFLARE_STREAM_API_TOKEN ?? '',
	})

	const key = await client.createSigningKey()
	console.log(`CLOUDFLARE_STREAM_SIGNING_KEY_ID=${key.id}`)
	// Base64 PEM, accepted as-is by the plugin
	console.log(`CLOUDFLARE_STREAM_SIGNING_KEY_PEM=${key.pem}`)

	const webhookUrl = process.argv[2] ?? ''
	if (webhookUrl !== '') {
		const existing = await client.getWebhook()
		const current = existing?.notificationUrl ?? ''
		if (current !== '' && current !== webhookUrl) {
			console.warn(`Replacing the existing webhook ${current}`)
		}
		const webhook = await client.setWebhook(webhookUrl)
		console.log(`CLOUDFLARE_STREAM_WEBHOOK_SECRET=${webhook.secret}`)
	}
}

// Like top-level await: an error rejects main(), and Node prints it and exits non-zero.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- node/no-top-level-await rules out the alternative for this CLI entry point
void main()
