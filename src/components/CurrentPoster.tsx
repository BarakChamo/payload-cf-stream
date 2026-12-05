'use client'

import { ShimmerEffect } from '@payloadcms/ui'
import React from 'react'

import { Notice } from './ui.js'
import { useT } from './useT.js'

/** @description The saved poster, the error reading it, or a placeholder while it loads. */
export function CurrentPoster({
	error,
	poster,
}: {
	error: null | string
	poster: string | undefined
}): React.JSX.Element {
	const t = useT()
	let content: React.ReactNode
	if (typeof poster === 'string' && poster !== '') {
		content = (
			<img
				alt={t('payload-video-streaming:posterCurrent')}
				className="pvs-thumb"
				data-testid="poster-current"
				decoding="async"
				src={poster}
			/>
		)
	} else if (error !== null && error !== '') {
		content = <Notice tone="danger">{error}</Notice>
	} else {
		content = (
			<div className="pvs-thumb" style={{ overflow: 'hidden' }}>
				<ShimmerEffect height="100%" width="100%" />
			</div>
		)
	}
	return (
		<figure className="pvs-poster__current">
			{content}
			<figcaption className="pvs-muted">{t('payload-video-streaming:posterSaved')}</figcaption>
		</figure>
	)
}
