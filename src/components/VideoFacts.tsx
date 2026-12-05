'use client'

import React from 'react'

import type { VideoDoc } from '../types.js'
import { formatBytes, formatDuration } from './format.js'
import { useT } from './useT.js'

/** @description A ready video's length, size, file size and provider id. */
export function VideoFacts({
	info,
	providerLabel,
	uid,
}: {
	info: Partial<VideoDoc>
	providerLabel: string | undefined
	uid: string | undefined
}): React.JSX.Element {
	const t = useT()
	const { height, width } = info
	return (
		<dl className="pvs-facts">
			<div>
				<dt>{t('payload-video-streaming:factLength')}</dt>
				<dd>{formatDuration(info.duration)}</dd>
			</div>
			{typeof width === 'number' && width !== 0 && typeof height === 'number' && height !== 0 ? (
				<div>
					<dt>{t('payload-video-streaming:factSize')}</dt>
					<dd>
						{width}×{height}
					</dd>
				</div>
			) : null}
			{(info.size ?? 0) > 0 ? (
				<div>
					<dt>{t('payload-video-streaming:factFile')}</dt>
					<dd>{formatBytes(info.size ?? 0)}</dd>
				</div>
			) : null}
			<div>
				<dt>
					{t('payload-video-streaming:factId', {
						provider: providerLabel ?? t('payload-video-streaming:fieldProvider'),
					})}
				</dt>
				<dd>
					<code>{uid}</code>
				</dd>
			</div>
		</dl>
	)
}
