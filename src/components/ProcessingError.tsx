'use client'

import React from 'react'

import { Notice } from './ui.js'
import { useT } from './useT.js'

/** @description Why the provider could not process the video, and what to do. */
export function ProcessingError({
	error,
	providerLabel,
}: {
	error: null | undefined | { code?: null | string; message?: null | string }
	providerLabel: string
}): React.JSX.Element {
	const t = useT()
	const code = error?.code
	const message = error?.message
	return (
		<Notice tone="danger">
			{typeof code === 'string' && code !== ''
				? t('payload-video-streaming:processingFailedCode', { code, provider: providerLabel })
				: t('payload-video-streaming:processingFailed', { provider: providerLabel })}
			{typeof message === 'string' && message !== '' ? `: ${message}` : '.'}{' '}
			{t('payload-video-streaming:processingFailedHint')}
		</Notice>
	)
}
