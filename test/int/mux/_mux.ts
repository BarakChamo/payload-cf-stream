import type { PlaybackUrls } from '../../../src/core/provider.js'
import { decodeMuxToken } from '../../../src/providers/mux/signing.js'
import type { VideoPlayback } from '../../../src/types.js'
/** @description Shared setup and helpers of the Mux playback suites. */
import { defined } from '../../helpers/defined.js'
import { setupMuxPayload, SLUG } from '../../helpers/payload.js'
import { json } from '../_helpers.js'

export type MuxContext = Awaited<ReturnType<typeof setupMuxPayload>>

/** @description Mux with local signing, serving the HLS fixture. */
export const setupMuxPlayback = async (): Promise<MuxContext> =>
	setupMuxPayload({
		fakeOptions: { hlsFixtureDir: new URL('../../fixtures/hls', import.meta.url).pathname },
		providerOptions: (fake) => fake.localSigningOptions(),
	})

/** @description A playback response whose URLs were handed out. */
export type Playback = VideoPlayback & { urls: PlaybackUrls }

/** @description `GET /videos/:id/playback` as a viewer (fails when it hands out no URLs). */
export const playback = async (ctx: MuxContext, id: number | string): Promise<Playback> => {
	const res = await ctx.api('GET', `/${SLUG}/${id}/playback`, { as: 'viewer' })
	const body = await json<VideoPlayback>(res)
	return { ...body, urls: defined(body.urls, 'the playback URLs') }
}

/** @description The claims of the Mux token in a URL's `param` query parameter. */
export const token = (url: string | undefined, param = 'token'): Record<string, unknown> => {
	const value = new URL(defined(url, 'the URL')).searchParams.get(param)
	return decodeMuxToken(defined(value, `the ${param} parameter`)).payload
}

/** @description The status of fetching `url`. */
export const fetchStatus = async (url: string | URL | undefined): Promise<number> => {
	const res = await fetch(defined(url, 'the URL'))
	return res.status
}

/** @description The body of fetching `url`, as text. */
export const fetchText = async (url: string | URL): Promise<string> => {
	const res = await fetch(url)
	return res.text()
}
