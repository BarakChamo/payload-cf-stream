import type { CollectionConfig, Config } from 'payload'

import { initI18n } from '@payloadcms/translations'
import { en as payloadEn } from '@payloadcms/translations/languages/en'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { translations as publicTranslations, TRANSLATIONS_NAMESPACE } from '../../src/index.js'
import { videoPlugin, withTranslations } from '../../src/plugin.js'
import { en } from '../../src/translations/en.js'
import { englishText, i18nLabel, translate, translations } from '../../src/translations/index.js'
import { StubProvider } from '../helpers/stubProvider.js'

const NS = 'payload-video-streaming'
const SRC = join(import.meta.dirname, '../../src')

const applyPlugin = (disabled: boolean, i18n: Config['i18n']): Config =>
  videoPlugin({ disabled, providers: [new StubProvider()] })({ i18n } as unknown as Config) as Config

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(name) ? [path] : []
  })

describe('translations', () => {
  it('are exported under the plugin namespace', () => {
    expect(TRANSLATIONS_NAMESPACE).toBe(NS)
    expect(publicTranslations).toBe(translations)
    expect(translations.en[NS]).toBe(en)
  })

  it('cover every key the source uses, and the source uses every key', () => {
    const used = new Set<string>()
    for (const file of sourceFiles(SRC)) {
      if (file === join(SRC, 'translations', 'en.ts')) {
        continue
      }
      for (const match of readFileSync(file, 'utf8').matchAll(/'payload-video-streaming:([A-Za-z0-9_]+)'/g)) {
        used.add(match[1]!)
      }
    }
    expect(used.size).toBeGreaterThan(100)
    const keys = new Set(Object.keys(en).map((k) => k.replace(/_(zero|one|two|few|many|other)$/, '')))
    expect([...used].filter((k) => !keys.has(k))).toEqual([])
    expect([...keys].filter((k) => !used.has(k))).toEqual([])
  })

  it('interpolate and fall back to English', () => {
    expect(englishText(`${NS}:listIntro`, { provider: 'Mux' })).toBe('Videos upload straight from your browser to Mux.')
    expect(englishText(`${NS}:bulkSummary`, { count: 2, done: 1 })).toBe('1 of 2 uploaded')
    // Outside the admin, Payload's context `t` returns the key (or nothing): English is used.
    expect(translate((key) => key, `${NS}:uploadVideo`)).toBe('Upload video')
    expect(translate(() => undefined, `${NS}:uploadVideo`)).toBe('Upload video')
    expect(translate(undefined, `${NS}:uploadVideo`)).toBe('Upload video')
    expect(translate(() => 'Video hochladen', `${NS}:uploadVideo`)).toBe('Video hochladen')
  })

  it('merge into the config, keeping the user’s overrides, languages and namespaces', () => {
    const i18n = withTranslations({
      fallbackLanguage: 'de',
      translations: {
        de: { [NS]: { uploadVideo: 'Video hochladen' } },
        en: { [NS]: { uploadVideo: 'Add a video' }, general: { cancel: 'Stop' }, myApp: { hello: 'Hello' } },
      } as never,
    })
    const merged = i18n.translations as Record<string, Record<string, Record<string, string>>>
    expect(i18n.fallbackLanguage).toBe('de')
    expect(merged.en![NS]!.uploadVideo).toBe('Add a video')
    expect(merged.en![NS]!.importFromUrl).toBe('Import from URL')
    expect(merged.en!.general).toEqual({ cancel: 'Stop' })
    expect(merged.en!.myApp).toEqual({ hello: 'Hello' })
    expect(merged.de![NS]).toEqual({ uploadVideo: 'Video hochladen' })
    // The plugin's own object is never mutated.
    expect(en.uploadVideo).toBe('Upload video')
    expect(withTranslations(undefined).translations).toEqual(translations)
  })

  it('are added by the plugin, also when disabled', () => {
    for (const disabled of [false, true]) {
      const config = applyPlugin(disabled, { translations: { en: { [NS]: { collectionPlural: 'Clips' } } } as never })
      const merged = config.i18n?.translations as Record<string, Record<string, Record<string, string>>>
      expect(merged.en![NS]!.collectionPlural).toBe('Clips')
      expect(merged.en![NS]!.collectionSingular).toBe('Video')
    }
  })

  it("resolve through Payload's i18n, on the server and in the admin's client translations", async () => {
    const config = applyPlugin(false, { translations: { en: { [NS]: { uploadVideo: 'Add a video' } } } as never })
    const i18nConfig = { fallbackLanguage: 'en', supportedLanguages: { en: payloadEn }, translations: config.i18n!.translations } as never
    for (const context of ['api', 'client'] as const) {
      const i18n = await initI18n({ config: i18nConfig, context, language: 'en' } as never)
      const t = i18n.t as (key: string, vars?: object) => string
      expect(t(`${NS}:uploadVideo`)).toBe('Add a video')
      expect(t(`${NS}:listIntro`, { provider: 'Bunny Stream' })).toBe('Videos upload straight from your browser to Bunny Stream.')
      // Labels of the collection resolve with Payload's `t`.
      const videos = config.collections!.find((c) => c.slug === 'videos') as CollectionConfig
      const label = videos.labels!.plural as (args: { t: unknown }) => string
      expect(label({ t: i18n.t })).toBe('Videos')
      expect(i18nLabel(`${NS}:statusWaiting`)({ t: i18n.t })).toBe('Waiting for upload')
    }
  })
})
