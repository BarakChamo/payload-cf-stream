import type { VideoStatus } from '../core/status.js'
import { en } from './en.js'

/** @description Namespace of the plugin's admin strings: `t('payload-video-streaming:uploadVideo')`. */
export const TRANSLATIONS_NAMESPACE = 'payload-video-streaming'

/** @description The plugin's admin strings for one language (`en` is the reference). */
export type VideoTranslations = typeof en

/** @description A plugin translation key without its plural suffix, e.g. `uploadVideo`. */
export type VideoTranslationKeyName = keyof VideoTranslations extends infer K
	? K extends `${infer Base}_${'few' | 'many' | 'one' | 'other' | 'two' | 'zero'}`
		? Base
		: K & string
	: never

/** @description A full plugin translation key, e.g. `payload-video-streaming:uploadVideo`. */
export type VideoTranslationKey = `${typeof TRANSLATIONS_NAMESPACE}:${VideoTranslationKeyName}`

/**
 * @description The plugin's admin translations, in the shape of Payload's `i18n.translations`.
 * English only: base other languages on `translations.en['payload-video-streaming']`. The plugin
 * adds these to your config; your own `i18n.translations` win, so you can override single strings.
 */
export const translations = { en: { [TRANSLATIONS_NAMESPACE]: en } } as {
	en: { [TRANSLATIONS_NAMESPACE]: VideoTranslations }
}

type Vars = Record<string, unknown>
/**
 * @description Payload's `t` (`i18n.t`, `req.t`, `useTranslation().t`), loosely typed for custom
 * keys.
 */
export type LooseT = (key: string, vars?: Vars) => string | undefined

const PLURALS = ['_zero', '_one', '_two', '_many', '_few', '_other'] as const

/** @description The English string, with Payload's `{{var}}` interpolation and plural suffixes. */
export const englishText = (key: VideoTranslationKey, vars?: Vars): string => {
	const name = key.slice(TRANSLATIONS_NAMESPACE.length + 1)
	const table = en as Record<string, string>
	const count = typeof vars?.count === 'number' ? vars.count : undefined
	const suffix =
		count === undefined
			? undefined
			: PLURALS.find(
					(s) =>
						`${name}${s}` in table &&
						(s === '_one' ? count === 1 : s === '_zero' ? count === 0 : s === '_other'),
				)
	const text = table[suffix ? `${name}${suffix}` : name] ?? key
	return vars
		? text.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, v: string) =>
				vars[v] === undefined || vars[v] === null ? match : String(vars[v]),
			)
		: text
}

/**
 * @description Translates a plugin key with Payload's `t`. Falls back to English when the key isn't
 * in the active translations (e.g. a component rendered outside the admin, without Payload's
 * translation context).
 */
export const translate = (t: LooseT | undefined, key: VideoTranslationKey, vars?: Vars): string => {
	const out = t?.(key, vars)
	return typeof out === 'string' && out !== '' && out !== key ? out : englishText(key, vars)
}

/**
 * @description A Payload label / description function for a plugin key: `label:
 * i18nLabel('payload-video-streaming:fieldTitle')`.
 */
export const i18nLabel =
	(key: VideoTranslationKey) =>
	({ t }: { t: unknown }): string =>
		translate(t as LooseT, key)

/** @description Translation keys of the video statuses. */
export const STATUS_KEYS: Record<VideoStatus, VideoTranslationKey> = {
	error: 'payload-video-streaming:statusError',
	processing: 'payload-video-streaming:statusProcessing',
	queued: 'payload-video-streaming:statusQueued',
	ready: 'payload-video-streaming:statusReady',
	waiting: 'payload-video-streaming:statusWaiting',
}
