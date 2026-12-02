#!/usr/bin/env node
/**
 * Runs the in-memory Cloudflare Stream emulator as a standalone process for local development.
 *
 *   npx payload-cf-stream-fake --port 4870
 *   npx payload-cf-stream-fake --hls-fixture ./media/hls   # serve real HLS media for every ready video
 *
 * Then configure the plugin with:
 *   accountId: 'fake-account', apiToken: 'fake-token',
 *   apiBaseUrl: 'http://127.0.0.1:4870/client/v4', deliveryBaseUrl: 'http://127.0.0.1:4870/delivery'
 */
import { startFakeStream } from '../testing/fakeStream.js'

const arg = (name: string): string | undefined => {
  const idx = process.argv.indexOf(`--${name}`)
  return idx === -1 ? undefined : process.argv[idx + 1]
}

const port = Number(arg('port') ?? process.env.CF_STREAM_FAKE_PORT ?? process.env.PORT ?? 4870)
const delay = Number(arg('delay') ?? process.env.CF_STREAM_FAKE_DELAY_MS ?? 1500)
// e.g. behind portless: `portless fake.myapp npx payload-cf-stream-fake --public-url http://fake.myapp.localhost`
const publicUrl = arg('public-url') ?? process.env.CF_STREAM_FAKE_PUBLIC_URL
// A directory holding an HLS rendition (master `video.m3u8` + media playlist + segments), so real
// players (hls.js, Video.js…) can play something. Without it, manifests are minimal stubs.
const hlsFixtureDir = arg('hls-fixture') ?? process.env.CF_STREAM_FAKE_HLS_DIR

const fake = await startFakeStream({ hlsFixtureDir, port, processingDelayMs: delay, publicUrl })
console.log(`[payload-cf-stream] fake Cloudflare Stream listening on ${fake.url}`)
console.log(`  apiBaseUrl:      ${fake.apiBaseUrl}`)
console.log(`  deliveryBaseUrl: ${fake.deliveryBaseUrl}`)
console.log(`  accountId:       ${fake.accountId}   apiToken: ${fake.apiToken}`)

const shutdown = () => {
  void fake.stop().finally(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
