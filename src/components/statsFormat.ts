'use client'

import { useTranslation } from '@payloadcms/ui'
import { useMemo } from 'react'

import type { VideoStatsResult } from '../core/stats.js'
import { formatDuration } from './format.js'

/** @description Number, percent, region and date formatting in the admin's language. */
export interface StatsFormat {
	day: (iso: string) => string
	lang: string | undefined
	number: Intl.NumberFormat
	percent: Intl.NumberFormat
	regions: Intl.DisplayNames | null
}

/** @description Which metrics the provider reports. */
interface StatsHas {
	views: boolean
	watch: boolean
}

/** @description What every stats table gets. */
export interface StatsTableProps {
	format: StatsFormat
	has: StatsHas
	stats: VideoStatsResult
}

/** @description A watch time as `1:05`, or a dash when the provider doesn't report it. */
export const watchText = (seconds?: number) =>
	seconds === undefined ? '—' : formatDuration(seconds)

/**
 * @description The translation context as read at runtime: outside the admin (no provider), `i18n`
 * can be missing.
 */
interface MaybeLanguage {
	i18n?: { language?: string }
}

/** @description Formatters for the admin's language (the browser's, outside the admin). */
export const useStatsFormat = (): StatsFormat => {
	const translation: MaybeLanguage = useTranslation()
	const language = translation.i18n?.language
	const lang = language === undefined || language === '' ? undefined : language
	const number = useMemo(() => new Intl.NumberFormat(lang), [lang])
	const percent = useMemo(
		() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0, style: 'percent' }),
		[lang],
	)
	const regions = useMemo(() => {
		try {
			return new Intl.DisplayNames(lang === undefined ? undefined : [lang], { type: 'region' })
		} catch {
			return null
		}
	}, [lang])
	const day = (iso: string) =>
		new Date(iso).toLocaleDateString(lang, {
			day: 'numeric',
			month: 'short',
			timeZone: 'UTC',
			year: 'numeric',
		})
	return { day, lang, number, percent, regions }
}
