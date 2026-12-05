/**
 * @description The fake provider started by `npm run dev` (see scripts/dev.ts). It runs as its own process so it
 * survives Next.js worker restarts; this builds the provider factory options that point at it.
 */
import { FAKE_PROVIDERS, isFakeProviderId } from 'payload-video-streaming/testing'
import type { FakeProviderEntry, FakeProviderId } from 'payload-video-streaming/testing'

import { envOr } from './env.js'

/** @description `VIDEO_PROVIDER` (default `cloudflare`). */
export const devProvider = (): FakeProviderId => {
	const id = envOr('VIDEO_PROVIDER', 'cloudflare')
	if (!isFakeProviderId(id)) {
		throw new Error(
			`VIDEO_PROVIDER=${id} is not a known provider (${Object.keys(FAKE_PROVIDERS).join(', ')})`,
		)
	}
	return id
}

/**
 * @description The provider, pointed at the running fake. Providers that need something from the
 * fake first (Mux: a signing key) get it here; when the fake isn't running (e.g.
 * `generate:importmap`) they go without.
 */
export const fakeProvider = async (provider: FakeProviderId, overrides: object = {}) => {
	// Behind portless the fake has a named URL (see scripts/dev.ts); otherwise it's on a local port.
	const url = envOr(
		'VIDEO_FAKE_PUBLIC_URL',
		`http://127.0.0.1:${Number(envOr('VIDEO_FAKE_PORT', '4870'))}`,
	)
	const entry: FakeProviderEntry = FAKE_PROVIDERS[provider]
	const extra = entry.devOptions ? await entry.devOptions(url).catch(() => null) : {}
	// Without the fake (and so without a Mux signing key), a signed instance can't be configured; nothing
	// plays then anyway, so it goes unsigned.
	const { signedPlayback, ...rest } = overrides as { signedPlayback?: boolean }
	return entry.provider(
		{ ...entry.optionsForUrl(url), ...extra },
		extra === null ? rest : { ...rest, signedPlayback },
	)
}
