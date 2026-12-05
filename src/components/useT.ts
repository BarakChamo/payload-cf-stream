'use client'

import { useTranslation } from '@payloadcms/ui'
import { useCallback } from 'react'

import type { VideoTranslationKey } from '../translations/index.js'
import { translate } from '../translations/index.js'

export type VideoT = (key: VideoTranslationKey, vars?: Record<string, unknown>) => string

/**
 * @description The translation context as read at runtime: outside the admin (no provider), `i18n`
 * can be missing.
 */
interface MaybeTranslation {
	i18n?: { t: VideoT }
}

/**
 * @description Payload's `useTranslation().t` for the plugin's keys
 * (`t('payload-video-streaming:uploadVideo')`), falling back to English outside the admin's
 * translation context.
 */
export const useT = (): VideoT => {
	const translation: MaybeTranslation = useTranslation<object, VideoTranslationKey>()
	const t = translation.i18n?.t
	return useCallback<VideoT>(
		(key, vars) =>
			translate(t === undefined ? undefined : (_key, options) => t(key, options), key, vars),
		[t],
	)
}
