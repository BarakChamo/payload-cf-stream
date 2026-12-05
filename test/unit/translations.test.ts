import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { initI18n } from '@payloadcms/translations'
import { en as payloadEn } from '@payloadcms/translations/languages/en'
import type { Config } from 'payload'
import { describe, expect, it } from 'vitest'

import { translations as publicTranslations, TRANSLATIONS_NAMESPACE } from '../../src/index.js'
import { videoPlugin, withTranslations } from '../../src/plugin.js'
import { en } from '../../src/translations/en.js'
import { englishText, i18nLabel, translate, translations } from '../../src/translations/index.js'
import { defined } from '../helpers/defined.js'
import { StubProvider } from '../helpers/stubProvider.js'
import { typed } from '../helpers/typed.js'

const NS = 'payload-video-streaming'
const SRC = join(import.meta.dirname, '../../src')

type Translations = Record<string, Record<string, Record<string, string>>>

const applyPlugin = async (disabled: boolean, i18n: Config['i18n']): Promise<Config> =>
	videoPlugin({ disabled, providers: [new StubProvider()] })(typed<Config>({ i18n }))

/** @description Every .ts/.tsx file under `dir`, except the English dictionary itself. */
const sourceFiles = async (dir: string): Promise<string[]> => {
	const entries = await readdir(dir, { recursive: true, withFileTypes: true })
	return entries
		.filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
		.map((entry) => join(entry.parentPath, entry.name))
		.filter((file) => file !== join(SRC, 'translations', 'en.ts'))
}

describe('translations', () => {
	it('are exported under the plugin namespace', () => {
		expect(TRANSLATIONS_NAMESPACE).toBe(NS)
		expect(publicTranslations).toBe(translations)
		expect(translations.en[NS]).toBe(en)
	})

	it('cover every key the source uses, and the source uses every key', async () => {
		const used = new Set<string>()
		for (const file of await sourceFiles(SRC)) {
			const text = await readFile(file, 'utf8')
			for (const match of text.matchAll(/'payload-video-streaming:(?<key>[A-Za-z0-9_]+)'/gu)) {
				used.add(defined(match.groups?.key, 'translation key'))
			}
		}
		expect(used.size).toBeGreaterThan(100)
		const keys = new Set(
			Object.keys(en).map((k) => k.replace(/_(?:zero|one|two|few|many|other)$/u, '')),
		)
		expect([...used].filter((k) => !keys.has(k))).toStrictEqual([])
		expect([...keys].filter((k) => !used.has(k))).toStrictEqual([])
	})

	it('interpolate and fall back to English', () => {
		expect(englishText(`${NS}:listIntro`, { provider: 'Mux' })).toBe(
			'Videos upload straight from your browser to Mux.',
		)
		expect(englishText(`${NS}:bulkSummary`, { count: 2, done: 1 })).toBe('1 of 2 uploaded')
		// Outside the admin, Payload's context `t` returns the key (or nothing): English is used.
		expect(translate((key) => key, `${NS}:uploadVideo`)).toBe('Upload video')
		expect(translate(() => {}, `${NS}:uploadVideo`)).toBe('Upload video')
		expect(translate(undefined, `${NS}:uploadVideo`)).toBe('Upload video')
		expect(translate(() => 'Video hochladen', `${NS}:uploadVideo`)).toBe('Video hochladen')
	})

	it('merge into the config, keeping the user’s overrides, languages and namespaces', () => {
		const i18n = withTranslations({
			fallbackLanguage: 'de',
			translations: {
				de: { [NS]: { uploadVideo: 'Video hochladen' } },
				en: {
					[NS]: { uploadVideo: 'Add a video' },
					general: { cancel: 'Stop' },
					myApp: { hello: 'Hello' },
				},
			},
		})
		const merged = typed<Translations>(i18n.translations)
		const mergedEn = defined(merged.en, 'merged en')
		expect(i18n.fallbackLanguage).toBe('de')
		expect(defined(mergedEn[NS]).uploadVideo).toBe('Add a video')
		expect(defined(mergedEn[NS]).importFromUrl).toBe('Import from URL')
		expect(mergedEn.general).toStrictEqual({ cancel: 'Stop' })
		expect(mergedEn.myApp).toStrictEqual({ hello: 'Hello' })
		expect(defined(merged.de, 'merged de')[NS]).toStrictEqual({ uploadVideo: 'Video hochladen' })
		// The plugin's own object is never mutated.
		expect(en.uploadVideo).toBe('Upload video')
		expect(withTranslations(undefined).translations).toStrictEqual(translations)
	})

	it('are added by the plugin, also when disabled', async () => {
		for (const disabled of [false, true]) {
			const config = await applyPlugin(disabled, {
				translations: { en: { [NS]: { collectionPlural: 'Clips' } } },
			})
			const merged = typed<Translations>(config.i18n?.translations)
			const ours = defined(defined(merged.en, 'merged en')[NS], 'plugin namespace')
			expect(ours.collectionPlural).toBe('Clips')
			expect(ours.collectionSingular).toBe('Video')
		}
	})

	it("resolve through Payload's i18n, on the server and in the admin's client translations", async () => {
		const config = await applyPlugin(false, {
			translations: { en: { [NS]: { uploadVideo: 'Add a video' } } },
		})
		const i18nConfig = {
			fallbackLanguage: 'en',
			supportedLanguages: { en: payloadEn },
			translations: defined(config.i18n, 'i18n').translations,
		}
		for (const context of ['api', 'client'] as const) {
			const i18n = await initI18n(
				typed<Parameters<typeof initI18n>[0]>({ config: i18nConfig, context, language: 'en' }),
			)
			const t = typed<(key: string, vars?: object) => string>(i18n.t)
			expect(t(`${NS}:uploadVideo`)).toBe('Add a video')
			expect(t(`${NS}:listIntro`, { provider: 'Bunny Stream' })).toBe(
				'Videos upload straight from your browser to Bunny Stream.',
			)
			// Labels of the collection resolve with Payload's `t`.
			const videos = defined(
				defined(config.collections, 'collections').find((c) => c.slug === 'videos'),
				'videos collection',
			)
			const label = typed<(args: { t: unknown }) => string>(defined(videos.labels, 'labels').plural)
			expect(label({ t: i18n.t })).toBe('Videos')
			expect(i18nLabel(`${NS}:statusWaiting`)({ t: i18n.t })).toBe('Waiting for upload')
		}
	})
})
