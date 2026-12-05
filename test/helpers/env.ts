import { isSet, loadDevEnv } from '../../dev/helpers/env.js'

/** @description Loads the repo-root .env (if present) without overriding variables already set. */
// oxlint-disable-next-line vitest/require-hook -- a setup module: the env must be loaded at import, before test files (which read it while being collected) and scripts run
loadDevEnv()
if (!isSet(process.env.PAYLOAD_SECRET)) {
	process.env.PAYLOAD_SECRET = 'payload-video-streaming-test-secret'
}
