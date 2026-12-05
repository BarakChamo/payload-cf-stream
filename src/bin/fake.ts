#!/usr/bin/env node
/**
 * @description Runs an in-memory fake video provider as a standalone process for local development.
 *
 * Npx payload-video-streaming-fake --port 4870 npx payload-video-streaming-fake --provider
 * cloudflare --hls-fixture ./media/hls # real HLS media.
 *
 * It prints the options to pass to the provider factory, e.g. for Cloudflare: cloudflareStream({
 * accountId: 'fake-account', apiToken: 'fake-token', apiBaseUrl: 'http://127.0.0.1:4870/client/v4',
 * deliveryBaseUrl: 'http://127.0.0.1:4870/delivery' })
 */
import { runFake } from './runFake.js'

// A rejection stays unhandled, so it is printed and exits non-zero as a top-level await would.
void runFake(process.argv.slice(2))
