import { defined } from '../helpers/defined.js'

/**
 * @description What the E2E suites expect from each provider's fake: the shape of its delivery URLs and how its
 * uploads travel. Everything else in the suites is provider-neutral.
 */
interface E2EDoc {
	assetId: string
	playbackId?: null | string
}

interface ProviderExpectations {
	/** @description HLS URL of a video (fake or real). */
	hls: RegExp
	/** @description How the iframe player's path ends for a (public) video (fake or real). */
	iframePath: (doc: E2EDoc) => string
	/**
	 * @description Query of the iframe for the hero block in the frontend suite (autoplay, loop,
	 * start at 1 s).
	 */
	iframeBlockParams: Record<string, string>
	/** @description An HLS master playlist request. */
	manifest: RegExp
	/** @description The id the fake player page shows. */
	playerId: (doc: E2EDoc) => string
	poster: (doc: E2EDoc) => RegExp
	/** @description An HLS media segment (or init segment) request. */
	segment: RegExp
	/** @description A signed iframe URL. */
	signedIframe: RegExp
	/**
	 * @description True when the dev app can't sign on the server (no signing key; Cloudflare then
	 * signs through its /token API from the playback endpoint, in the browser's request). Mux signs
	 * locally with the key the dev app gets from its fake.
	 */
	signsInBrowser: boolean
	/** @description The signed token takes the place of the video id in URLs (Cloudflare). */
	tokenReplacesId: boolean
	/**
	 * @description The browser's upload requests that carry file data, to hold them in pause/resume
	 * tests.
	 */
	uploadRequests: { method: string; url: string }
}

const escape = (s: string) => s.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)

const PROVIDER_EXPECTATIONS: Record<string, ProviderExpectations> = {
	cloudflare: {
		iframeBlockParams: { autoplay: 'true', loop: 'true', muted: 'true', startTime: '1s' },
		hls: /manifest\/video\.m3u8$/u,
		iframePath: (doc) => `/${doc.assetId}/iframe`,
		manifest: /\/delivery\/[^/]+\/manifest\/video\.m3u8$/u,
		playerId: (doc) => doc.assetId,
		poster: (doc) => new RegExp(`/delivery/${escape(doc.assetId)}/thumbnails/thumbnail\\.jpg`, 'u'),
		segment: /\/delivery\/.+\/manifest\/.+\.(?:m4s|mp4)$/u,
		signedIframe: /\/[\w-]+\.[\w-]+\.[\w-]+\/iframe/u,
		signsInBrowser: true,
		tokenReplacesId: true,
		uploadRequests: { method: 'PATCH', url: '**/tus/**' },
	},
	mux: {
		iframeBlockParams: { autoplay: 'true', loop: 'true', muted: 'true', 'start-time': '1' },
		hls: /\/[^/]+\.m3u8(?:\?|$)/u,
		iframePath: (doc) => `/${doc.playbackId}`,
		manifest: /\/stream\/[^/]+\.m3u8(?:\?|$)/u,
		playerId: (doc) => defined(doc.playbackId, 'playbackId'),
		poster: (doc) =>
			new RegExp(`/image/${escape(defined(doc.playbackId, 'playbackId'))}/thumbnail\\.jpg`, 'u'),
		segment: /\/stream\/[^/]+\/[^/?]+\.(?:m4s|mp4)(?:\?|$)/u,
		signedIframe: /\/[^/?]+\?(?:.+&)?playback-token=[\w-]+\.[\w-]+\.[\w-]+/u,
		signsInBrowser: false,
		tokenReplacesId: false,
		uploadRequests: { method: 'PUT', url: '**/upload/**' },
	},
	bunny: {
		// Bunny's player has its own parameter names, and autoplay is always explicit.
		iframeBlockParams: { autoplay: 'true', loop: 'true', muted: 'true', t: '1s' },
		hls: /\/playlist\.m3u8(?:\?|$)/u,
		iframePath: (doc) => `/${doc.assetId}`,
		manifest: /\/cdn\/.+\/playlist\.m3u8(?:\?|$)/u,
		playerId: (doc) => doc.assetId,
		poster: (doc) => new RegExp(`/cdn/${escape(doc.assetId)}/thumbnail\\.jpg`, 'u'),
		segment: /\/cdn\/.+\/[\w-]+\.(?:m4s|mp4)(?:\?|$)/u,
		signedIframe: /[?&]token=[0-9a-f]+/u,
		// Signing is a library setting on Bunny, done locally on the server (see test/int/bunny).
		signsInBrowser: false,
		tokenReplacesId: false,
		uploadRequests: { method: 'PATCH', url: '**/tusupload/**' },
	},
}

const provider = process.env.VIDEO_PROVIDER
export const E2E_PROVIDER = provider === undefined || provider === '' ? 'cloudflare' : provider

/** @description The expectations for the provider under test. */
export const expected = (): ProviderExpectations => {
	const found = PROVIDER_EXPECTATIONS[E2E_PROVIDER]
	if (!found) {
		throw new Error(
			`No E2E expectations for VIDEO_PROVIDER=${E2E_PROVIDER} (add them to test/e2e/providers.ts)`,
		)
	}
	return found
}
