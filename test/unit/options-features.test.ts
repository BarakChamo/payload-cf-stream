import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import { resolveOptions } from '../../src/options.js'
import { defined } from '../helpers/defined.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'
import { base, endpointPaths, findCollection, pluginConfig } from './options-support.js'

const sourceUrl = () => 'https://cdn.example.com/a.mp3'

const audioPlugin = (options: object, collections: Config['collections'] = []) =>
	pluginConfig({ providers: [new StubProvider()], ...options }, { collections })

const audioPaths = (options: object) =>
	endpointPaths(findCollection(audioPlugin(options), 'videos'))

describe('audio track options', () => {
	it('are on by default and can be turned off', () => {
		expect(resolveOptions(base).audioTracks).toStrictEqual({ enabled: true })
		expect(resolveOptions({ ...base, audioTracks: false }).audioTracks).toStrictEqual({
			enabled: false,
		})
		expect(
			resolveOptions({ ...base, audioTracks: { sourceCollection: 'media', sourceUrl } })
				.audioTracks,
		).toStrictEqual({
			enabled: true,
			sourceCollection: 'media',
			sourceUrl,
		})
	})

	it('rejects bad values', () => {
		expect(() =>
			resolveOptions({ ...base, audioTracks: { sourceCollection: 'bad slug!' } }),
		).toThrow(/sourceCollection/u)
		expect(() =>
			resolveOptions({ ...base, audioTracks: { sourceUrl: typed('https://x') } }),
		).toThrow(/sourceUrl/u)
	})

	it('needs an existing upload collection, and mounts no endpoints when off', async () => {
		// Checked when Payload starts, so a collection added by a later plugin counts.
		const onInit = defined(audioPlugin({ audioTracks: { sourceCollection: 'media' } }).onInit)
		const init = async (collections: Record<string, { config: { upload?: unknown } }>) =>
			onInit(typed({ collections }))
		await expect(init({})).rejects.toThrow(/"media" isn't one/u)
		await expect(init({ media: { config: {} } })).rejects.toThrow(/upload collection/u)
		await expect(init({ media: { config: { upload: true } } })).resolves.toBeUndefined()
		expect(audioPaths({})).toContain('/:id/audio-tracks')
		expect(audioPaths({ audioTracks: false })).not.toContain('/:id/audio-tracks')
		expect(audioPaths({ audioTracks: false })).not.toContain('/:id/audio-tracks/:trackId')
	})
})

const statsProvider = () => new StubProvider({ stats: true })

const statsPaths = (options: object) => {
	const config = pluginConfig({ providers: [statsProvider()], ...options })
	return endpointPaths(findCollection(config, 'videos'))
}

describe('stats options', () => {
	it('are on for every provider by default, cached 15 minutes, 30 days by default, with every admin table', () => {
		expect(resolveOptions({ providers: [statsProvider()] }).stats).toStrictEqual({
			admin: { collapsed: false, sections: ['totals', 'daily', 'countries', 'retention'] },
			cacheSeconds: 900,
			defaultRange: '30d',
			enabled: true,
		})
	})

	it('configure the admin panel: its tables and whether it starts collapsed, or no panel', () => {
		expect(
			resolveOptions({
				providers: [statsProvider()],
				stats: { admin: { collapsed: true, sections: ['daily', 'totals'] } },
			}).stats.admin,
		).toStrictEqual({
			collapsed: true,
			sections: ['daily', 'totals'],
		})
		expect(
			resolveOptions({ providers: [statsProvider()], stats: { admin: false } }).stats.admin,
		).toBe(false)
		expect(() =>
			resolveOptions({
				providers: [statsProvider()],
				stats: { admin: { sections: [typed('charts')] } },
			}),
		).toThrow(/unknown section "charts"/u)
	})

	it('can be turned off, limited to providers, and configured', () => {
		expect(resolveOptions({ providers: [statsProvider()], stats: false }).stats.enabled).toBe(false)
		expect(
			resolveOptions({
				providers: [statsProvider()],
				stats: { cacheSeconds: 0, defaultRange: '7d', providers: ['stub'] },
			}).stats,
		).toStrictEqual({
			admin: { collapsed: false, sections: ['totals', 'daily', 'countries', 'retention'] },
			cacheSeconds: 0,
			defaultRange: '7d',
			enabled: true,
			providers: ['stub'],
		})
	})

	it('rejects bad values', () => {
		expect(() =>
			resolveOptions({ providers: [statsProvider()], stats: { cacheSeconds: -1 } }),
		).toThrow(/cacheSeconds/u)
		expect(() =>
			resolveOptions({ providers: [statsProvider()], stats: { defaultRange: typed('1y') } }),
		).toThrow(/defaultRange/u)
		expect(() =>
			resolveOptions({ providers: [statsProvider()], stats: { providers: ['nope'] } }),
		).toThrow(/unknown provider "nope"/u)
	})

	it('mounts no stats endpoints when off', () => {
		expect(statsPaths({})).toStrictEqual(expect.arrayContaining(['/:id/stats', '/stats/library']))
		expect(statsPaths({ stats: false })).not.toStrictEqual(expect.arrayContaining(['/:id/stats']))
		expect(statsPaths({ stats: false })).not.toContain('/stats/library')
	})
})
