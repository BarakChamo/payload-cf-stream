import { describe, expect, it } from 'vitest'

import { isProviderError, ProviderError, UnsupportedFeatureError } from '../../src/core/errors.js'
import type { VideoProvider } from '../../src/core/provider.js'
import { ProviderRegistry, validateProvider } from '../../src/core/registry.js'
import { STUB_CAPABILITIES, StubProvider } from '../helpers/stubProvider.js'

const withCaps = (
	caps: Partial<VideoProvider['capabilities']>,
	extra: Partial<VideoProvider> = {},
): VideoProvider =>
	Object.assign(new StubProvider(), { capabilities: { ...STUB_CAPABILITIES, ...caps }, ...extra })

describe('validateProvider', () => {
	it('accepts a provider whose methods match its capabilities', () => {
		expect(() => {
			validateProvider(new StubProvider())
		}).not.toThrow()
	})

	it.each([
		[{ id: 'bad id!' }, /invalid provider id/],
		[
			{ capabilities: { ...STUB_CAPABILITIES, uploadProtocols: [] } },
			/at least one upload protocol/,
		],
	])('rejects malformed providers %#', (extra, error) => {
		expect(() => {
			validateProvider(Object.assign(new StubProvider(), extra))
		}).toThrow(error)
	})

	it.each([
		['importFromUrl', { importFromUrl: true }],
		['serverUpload', { serverUpload: true }],
		['adoptExisting', { adoptExisting: true }],
		['captions', { captions: { generate: false, upload: true } }],
		['audioTracks', { audioTracks: { language: false, rename: false, setDefault: false } }],
		['downloads', { downloads: { managed: 'video', types: ['default'] } }],
	] as const)('rejects a declared but missing %s capability', (name, caps) => {
		expect(() => {
			validateProvider(withCaps(caps as never))
		}).toThrow(new RegExp(`declares the ${name}.*does not implement`))
	})

	it('rejects implemented but undeclared features and mismatched caption actions', () => {
		expect(() => {
			validateProvider(withCaps({}, { importFromUrl: async () => ({}) as never }))
		}).toThrow(/does not declare the importFromUrl capability but implements it/)
		const captions = {
			list: async () => [],
			remove: async () => {},
			upload: async () => ({ language: 'en' }),
		}
		expect(() => {
			validateProvider(withCaps({ captions: { generate: true, upload: true } }, { captions }))
		}).toThrow(/captions.generate/)
		expect(() => {
			validateProvider(withCaps({ captions: { generate: false, upload: true } }, { captions }))
		}).not.toThrow()
		expect(() => {
			validateProvider(
				withCaps(
					{ webhooks: false },
					{ webhook: { handle: async () => ({ events: [], ok: true }) } },
				),
			)
		}).toThrow(/webhooks capability/)
	})

	it('checks audio track actions against the implementation', () => {
		const audioTracks = {
			add: async () => ({}) as never,
			list: async () => [],
			remove: async () => {},
		}
		const caps = { language: false, rename: false, setDefault: false }
		expect(() => {
			validateProvider(withCaps({ audioTracks: caps }, { audioTracks }))
		}).not.toThrow()
		expect(() => {
			validateProvider(withCaps({ audioTracks: { ...caps, rename: true } }, { audioTracks }))
		}).toThrow(/audioTracks.update/)
		expect(() => {
			validateProvider(
				withCaps(
					{ audioTracks: caps },
					{ audioTracks: { ...audioTracks, update: async () => ({}) as never } },
				),
			)
		}).toThrow(/audioTracks.update/)
		expect(() => {
			validateProvider(withCaps({}, { audioTracks }))
		}).toThrow(/does not declare the audioTracks capability/)
	})

	it('checks stats against the implementation, including library stats', () => {
		expect(() => {
			validateProvider(new StubProvider({ stats: true }))
		}).not.toThrow()
		const caps = { granularities: ['day'], historyDays: 30, library: true, metrics: ['views'] }
		expect(() => {
			validateProvider(withCaps({ stats: caps } as never))
		}).toThrow(/declares the stats.*does not implement/)
		const videoOnly = { stats: { video: async () => ({}) as never } }
		expect(() => {
			validateProvider(withCaps({ stats: caps } as never, videoOnly))
		}).toThrow(/stats.library/)
		expect(() => {
			validateProvider(withCaps({ stats: { ...caps, library: false } } as never, videoOnly))
		}).not.toThrow()
	})

	it('accepts library-managed downloads without per-video methods', () => {
		expect(() => {
			validateProvider(withCaps({ downloads: { managed: 'library', types: ['default'] } }))
		}).not.toThrow()
	})
})

describe('ProviderRegistry', () => {
	it('looks providers up by id, with the first one as the default', () => {
		const a = new StubProvider({ id: 'a' })
		const b = new StubProvider({ id: 'b' })
		const registry = new ProviderRegistry([a, b])
		expect(registry.defaultId).toBe('a')
		expect(registry.get()).toBe(a)
		expect(registry.get('b')).toBe(b)
		expect(registry.has('b')).toBe(true)
		expect(registry.size).toBe(2)
		expect(new ProviderRegistry([a, b], 'b').get()).toBe(b)
	})

	it('explains unknown providers (HTTP 501)', () => {
		const registry = new ProviderRegistry([new StubProvider({ id: 'a' })])
		expect(() => registry.get('mux')).toThrow(
			/"mux" is not configured. Add it to `providers` \(configured: "a"\)/,
		)
		try {
			registry.get('mux')
		} catch (error) {
			expect((error as { status?: number }).status).toBe(501)
		}
		expect(() => new ProviderRegistry([]).get()).toThrow(/No video provider is configured/)
	})

	it('gates features with UnsupportedFeatureError (501)', () => {
		const registry = new ProviderRegistry([new StubProvider()])
		const provider = registry.get()
		expect(() => {
			registry.require(provider, 'captions', true)
		}).not.toThrow()
		let error: unknown
		try {
			registry.require(provider, 'captions', false)
		} catch (error_) {
			error = error_
		}
		expect(error).toBeInstanceOf(UnsupportedFeatureError)
		expect(error).toMatchObject({
			message: 'The "Stub (stub)" provider does not support captions.',
			status: 501,
		})
	})
})

describe('ProviderError', () => {
	it('is recognised across module copies by its brand', () => {
		const err = new ProviderError('nope', { details: [{ code: 1 }], provider: 'x', status: 404 })
		expect(isProviderError(err)).toBe(true)
		expect(isProviderError({ isProviderError: true })).toBe(true)
		expect(isProviderError(new Error('x'))).toBe(false)
		expect(err).toMatchObject({
			details: [{ code: 1 }],
			isNotFound: true,
			provider: 'x',
			status: 404,
		})
	})
})
