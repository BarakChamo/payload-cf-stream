import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { ClientVideo } from '../../src/frontend/ClientVideo.js'
import type { UseVideoSourceResult } from '../../src/frontend/useVideoSource.js'
import { useVideoSource } from '../../src/frontend/useVideoSource.js'
import type { VideoPlayback } from '../../src/types.js'
// @vitest-environment happy-dom
import { defined } from '../helpers/defined.js'
import { requestUrl } from './_fetch.js'

const base = 'https://customer-abc.cloudflarestream.com'
const playback = (id = 'uid1', extra: Partial<VideoPlayback> = {}): VideoPlayback => ({
	assetId: 'uid1',
	provider: 'cloudflare',
	readyToStream: true,
	signed: false,
	signedPlayback: false,
	status: 'ready',
	urls: {
		dash: `${base}/${id}/manifest/video.mpd`,
		hls: `${base}/${id}/manifest/video.m3u8`,
		iframe: `${base}/${id}/iframe`,
		thumbnail: `${base}/${id}/thumbnails/thumbnail.jpg`,
		watch: `${base}/${id}/watch`,
	},
	...extra,
})

const json = (body: unknown, status = 200) => Response.json(body, { status })

/** @description A fetch double answering the playback endpoint and the document endpoint. */
const byEndpoint =
	(onPlayback: () => Response, onDocument: () => Response) => async (url: RequestInfo | URL) =>
		requestUrl(url).endsWith('/playback') ? onPlayback() : onDocument()

const settle = async () => {
	await new Promise<void>((r) => {
		setTimeout(r, 0)
	})
}

const renderHook = async (video: unknown, fetchImpl?: typeof fetch) => {
	const result: { current: UseVideoSourceResult | null } = { current: null }
	function Probe() {
		result.current = useVideoSource(video, {
			apiBase: '/cms/api/',
			collectionSlug: 'videos',
			fetch: fetchImpl,
		})
		return null
	}
	const root = createRoot(document.createElement('div'))
	await act(async () => {
		root.render(<Probe />)
	})
	await act(async () => {
		await settle()
	})
	return {
		result,
		unmount: () => {
			act(() => {
				root.unmount()
			})
		},
	}
}

beforeAll(() => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
	vi.restoreAllMocks()
})

describe('useVideoSource', () => {
	it('uses a populated document without any request', async () => {
		const fetchImpl = vi.fn<typeof fetch>()
		const { result, unmount } = await renderHook(
			{ id: 1, playback: playback(), title: 'A' },
			fetchImpl,
		)
		expect(fetchImpl).not.toHaveBeenCalled()
		expect(result.current).toMatchObject({
			error: null,
			loading: false,
			source: { hls: `${base}/uid1/manifest/video.m3u8`, title: 'A' },
		})
		unmount()
	})

	it('fetches an unpopulated video by id with the visitor session', async () => {
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			json({ id: 5, playback: playback(), title: 'Fetched' }),
		)
		const { result, unmount } = await renderHook(5, fetchImpl)
		expect(fetchImpl).toHaveBeenCalledTimes(1)
		expect(defined(fetchImpl.mock.calls[0])[0]).toBe('/cms/api/videos/5?depth=0')
		expect(defined(fetchImpl.mock.calls[0])[1]).toMatchObject({ credentials: 'include' })
		expect(result.current?.source).toMatchObject({ id: 5, title: 'Fetched' })
		unmount()
	})

	it('asks the playback endpoint for a token when the server could not sign', async () => {
		const signed = playback('jwt', {
			expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
			signedPlayback: true,
			signed: true,
		})
		const fetchImpl = vi.fn<typeof fetch>(
			byEndpoint(
				() => json(signed),
				() =>
					json({
						id: 'p1',
						playback: playback('x', { signedPlayback: true, urls: null }),
						title: 'Private',
					}),
			),
		)
		const { result, unmount } = await renderHook(
			{ id: 'p1', playback: playback('x', { signedPlayback: true, urls: null }) },
			fetchImpl,
		)
		expect(fetchImpl.mock.calls.map((c) => c[0])).toStrictEqual([
			'/cms/api/videos/p1?depth=0',
			'/cms/api/videos/p1/playback',
		])
		expect(result.current?.source).toMatchObject({
			hls: `${base}/jwt/manifest/video.m3u8`,
			signed: true,
			title: 'Private',
		})
		unmount()
	})

	it('reports access and not-found errors', async () => {
		const denied = await renderHook(
			{ id: 'p2', playback: playback('x', { signedPlayback: true, urls: null }) },
			vi.fn<typeof fetch>(
				byEndpoint(
					() => json({ errors: [] }, 403),
					() => json({ id: 'p2', playback: null }),
				),
			),
		)
		expect(denied.result.current?.error?.message).toBe('You may not watch this video')
		expect(denied.result.current?.source).toBeNull()
		denied.unmount()

		const missing = await renderHook(
			99,
			vi.fn<typeof fetch>(async () => json({}, 404)),
		)
		expect(missing.result.current?.error?.message).toBe('Video not found')
		missing.unmount()
	})

	it('fetches a fresh token when the server-signed one is about to expire', async () => {
		// Inside the 60s refresh margin
		const soon = new Date(Date.now() + 30_000).toISOString()
		const fresh = playback('fresh', {
			expiresAt: new Date(Date.now() + 7_200_000).toISOString(),
			signed: true,
		})
		const fetchImpl = vi.fn<typeof fetch>(
			byEndpoint(
				() => json(fresh),
				() => json({ id: 3, playback: playback('old', { expiresAt: soon, signed: true }) }),
			),
		)
		const { result, unmount } = await renderHook(
			{ id: 3, playback: playback('old', { expiresAt: soon, signed: true }) },
			fetchImpl,
		)
		expect(result.current?.source?.hls).toBe(`${base}/fresh/manifest/video.m3u8`)
		unmount()
	})
})

describe('ClientVideo', () => {
	it('renders the chosen player once the source loads', async () => {
		const container = document.createElement('div')
		const root = createRoot(container)
		const fetchImpl = vi.fn<typeof fetch>(async () =>
			json({ id: 8, playback: playback(), title: 'Client' }),
		)
		await act(async () => {
			root.render(
				<ClientVideo
					apiBase="/api"
					fetch={fetchImpl}
					player={({ source }) => (
						<video data-testid="custom" src={source.hls}>
							<track kind="captions" />
						</video>
					)}
					video={8}
				/>,
			)
		})
		await act(async () => {
			await settle()
		})
		expect(container.querySelector('[data-testid="custom"]')?.getAttribute('src')).toBe(
			`${base}/uid1/manifest/video.m3u8`,
		)
		act(() => {
			root.unmount()
		})
	})
})
