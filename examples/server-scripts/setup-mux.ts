/* eslint-disable no-console -- example scripts print their results */
/**
 * @description One-off Mux setup with the framework-agnostic client (no Payload needed): creates a
 * signing key for signed playback. The access token needs **System → Write** for this (Mux Video
 * read/write is enough for everything else, so you can use a separate token here).
 *
 * MUX_TOKEN_ID=… MUX_TOKEN_SECRET=… npx tsx examples/server-scripts/setup-mux.ts.
 *
 * Store the printed values in your secret manager / .env – Mux shows the private key only once.
 * Webhooks are configured in the Mux dashboard (Settings → Webhooks): point one at
 * https://www.example.com/api/videos/webhook/mux and copy its signing secret into
 * MUX_WEBHOOK_SECRET.
 */
import { MuxClient } from 'payload-video-streaming/mux'

const main = async () => {
	const client = new MuxClient({
		tokenId: process.env.MUX_TOKEN_ID ?? '',
		tokenSecret: process.env.MUX_TOKEN_SECRET ?? '',
	})

	const key = await client.createSigningKey()
	console.log(`MUX_SIGNING_KEY_ID=${key.id}`)
	// Base64 PEM, accepted as-is by the plugin
	console.log(`MUX_SIGNING_KEY_PRIVATE=${key.private_key}`)
}

// Like top-level await: an error rejects main(), and Node prints it and exits non-zero.
// oxlint-disable-next-line unicorn/prefer-top-level-await -- node/no-top-level-await rules out the alternative for this CLI entry point
void main()
