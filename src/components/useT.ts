'use client'

import { useTranslation } from '@payloadcms/ui'
import { useCallback } from 'react'

import type { LooseT, VideoTranslationKey } from '../translations/index.js'
import { translate } from '../translations/index.js'

export type VideoT = (key: VideoTranslationKey, vars?: Record<string, unknown>) => string

/**
 * @description Payload's `useTranslation().t` for the plugin's keys
 * (`t('payload-video-streaming:uploadVideo')`), falling back to English outside the admin's
 * translation context.
 */
export const useT = (): VideoT => {
	const { i18n } = useTranslation()
	const t = i18n?.t as LooseT | undefined
	return useCallback<VideoT>((key, vars) => translate(t, key, vars), [t])
}
