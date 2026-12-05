import { afterEach, describe, expect, it, vi } from 'vitest'

import { createPluginApi, VideoApiError } from '../../src/components/api.js'
import { defined } from '../helpers/defined.js'
import { typed } from '../helpers/typed.js'

interface Call {
	body?: BodyInit | null
	credentials?: RequestCredentials
	headers: Record<string, string>
	method: string
	url: string
}

const mockFetch = (status = 200, body: unknown = {}) => {
	const calls: Call[] = []
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit = {}) => {
			calls.push({
				body: init.body,
				credentials: init.credentials,
				headers: typed<Record<string, string>>(init.headers ?? {}),
				method: init.method ?? 'GET',
				url,
			})
			return new Response(body === undefined ? '' : JSON.stringify(body), { status })
		}),
	)
	return calls
}

/** @description The JSON body a recorded call sent. */
const jsonBody = (call: Call | undefined): unknown => {
	const { body } = defined(call, 'fetch call')
	if (typeof body !== 'string') {
		throw new TypeError('expected a JSON string body')
	}
	const parsed: unknown = JSON.parse(body)
	return parsed
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('createPluginApi (admin REST client)', () => {
	const api = createPluginApi('/api/', 'videos')

	it.each([
		[
			'addAudioTrack',
			async () => api.addAudioTrack(1, { label: 'Dub', url: 'https://x/a.m4a' }),
			'POST',
			'/api/videos/1/audio-tracks',
		],
		['audioTracks', async () => api.audioTracks(1), 'GET', '/api/videos/1/audio-tracks'],
		[
			'deleteAudioTrack',
			async () => api.deleteAudioTrack(1, 't 1'),
			'DELETE',
			'/api/videos/1/audio-tracks/t%201',
		],
		[
			'updateAudioTrack',
			async () => api.updateAudioTrack(1, 't1', { default: true }),
			'PATCH',
			'/api/videos/1/audio-tracks/t1',
		],
		['captions', async () => api.captions(1), 'GET', '/api/videos/1/captions'],
		[
			'createDownload',
			async () => api.createDownload(1, 'audio'),
			'POST',
			'/api/videos/1/downloads',
		],
		[
			'createUpload',
			async () => api.createUpload({ filename: 'a.mp4', provider: 'cloudflare', size: 1 }),
			'POST',
			'/api/videos/upload',
		],
		[
			'deleteCaption',
			async () => api.deleteCaption(1, 'pt-BR'),
			'DELETE',
			'/api/videos/1/captions/pt-BR',
		],
		[
			'deleteDownload',
			async () => api.deleteDownload(1, 'default'),
			'DELETE',
			'/api/videos/1/downloads/default',
		],
		['downloads', async () => api.downloads(1), 'GET', '/api/videos/1/downloads'],
		[
			'generateCaption',
			async () => api.generateCaption(1, 'en'),
			'POST',
			'/api/videos/1/captions/en/generate',
		],
		[
			'importFromUrl',
			async () => api.importFromUrl('https://x/y.mp4', 'T'),
			'POST',
			'/api/videos/import',
		],
		['playback', async () => api.playback(1), 'GET', '/api/videos/1/playback'],
		['sync', async () => api.sync(1), 'POST', '/api/videos/1/sync'],
	] as const)('%s → %s %s', async (_name, run, method, url) => {
		const calls = mockFetch()
		await run()
		expect(calls[0]).toMatchObject({ credentials: 'include', method, url })
	})

	it('sends JSON bodies with a content type', async () => {
		const calls = mockFetch()
		await api.importFromUrl('https://x/y.mp4', 'T')
		expect(defined(calls[0]).headers['Content-Type']).toBe('application/json')
		expect(jsonBody(calls[0])).toStrictEqual({
			title: 'T',
			url: 'https://x/y.mp4',
		})
		await api.importFromUrl('https://x/y.mp4', undefined, 'mux')
		expect(jsonBody(calls[1])).toStrictEqual({
			provider: 'mux',
			url: 'https://x/y.mp4',
		})
	})

	it('uploads captions as multipart without forcing a content type', async () => {
		const calls = mockFetch()
		await api.uploadCaption(1, 'en', new File(['WEBVTT'], 'en.vtt', { type: 'text/vtt' }))
		expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/videos/1/captions/en' })
		expect(defined(calls[0]).body).toBeInstanceOf(FormData)
		expect(defined(calls[0]).headers['Content-Type']).toBeUndefined()
	})

	it('uploads files to an upload collection and resolves the new id', async () => {
		const calls = mockFetch(201, { doc: { id: 7 } })
		await expect(
			api.uploadToCollection('media', new File(['x'], 'dub.mp3', { type: 'audio/mpeg' })),
		).resolves.toBe(7)
		expect(calls[0]).toMatchObject({ credentials: 'include', method: 'POST', url: '/api/media' })
		expect(defined(calls[0]).body).toBeInstanceOf(FormData)
		mockFetch(403, { errors: [{ message: 'Not allowed' }] })
		await expect(api.uploadToCollection('media', new File(['x'], 'dub.mp3'))).rejects.toMatchObject(
			{ message: 'Not allowed', status: 403 },
		)
	})

	it('throws VideoApiError with the server message or a fallback', async () => {
		mockFetch(403, { errors: [{ message: 'Nope' }] })
		await expect(api.sync(1)).rejects.toMatchObject({ message: 'Nope', status: 403 })
		mockFetch(500, undefined)
		const err = await api.sync(1).catch((error: unknown) => error)
		expect(err).toBeInstanceOf(VideoApiError)
		expect(err).toMatchObject({ message: 'Request failed (HTTP 500)', status: 500 })
	})

	it('handles empty successful responses', async () => {
		mockFetch(200, undefined)
		await expect(api.deleteCaption(1, 'en')).resolves.toStrictEqual({})
	})
})
