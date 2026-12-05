'use client'

import { CopyToClipboard, ShimmerEffect } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { PlaybackUrls } from '../core/provider.js'
import type { VideoTranslationKey } from '../translations/index.js'
import type { VideoPlayback } from '../types.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'
import { Notice } from './ui.js'
import { useT } from './useT.js'

/**
 * @description The playback URLs listed under the player, with their labels (text or a
 * translation).
 */
const URL_KEYS: readonly (readonly [
	keyof PlaybackUrls,
	{ key: VideoTranslationKey } | { text: string },
])[] = [
	['hls', { text: 'HLS' }],
	['dash', { text: 'DASH' }],
	['iframe', { key: 'payload-video-streaming:urlPlayer' }],
	['watch', { key: 'payload-video-streaming:urlWatch' }],
	['poster', { key: 'payload-video-streaming:urlPoster' }],
	['thumbnail', { key: 'payload-video-streaming:urlThumbnail' }],
	['storyboard', { key: 'payload-video-streaming:urlStoryboard' }],
]

/** @description A URL of the list, if the provider has one. */
const urlOf = (urls: PlaybackUrls, key: keyof PlaybackUrls): string | undefined => {
	const url: unknown = urls[key]
	return typeof url === 'string' && url !== '' ? url : undefined
}

/**
 * @description The admin's preview of a ready video: the provider's player and its playback URLs.
 * A new `refreshKey` (another asset, signing turned on or off) reads the playback again.
 */
export function Player({
	id,
	api,
	refreshKey,
}: {
	api: PluginApi
	id: number | string
	refreshKey: string
}): React.JSX.Element {
	const t = useT()
	// A new asset (e.g. after a replacement) gets a fresh attempt: results of earlier reads are ignored.
	const readKey = `${String(id)}|${refreshKey}`
	const [result, setResult] = useState<
		null | { error: string; key: string } | { key: string; playback: VideoPlayback }
	>(null)

	useEffect(() => {
		let cancelled = false
		api
			.playback(id)
			.then((playback) => {
				if (!cancelled) {
					setResult({ key: readKey, playback })
				}
			})
			.catch((error_: unknown) => {
				if (!cancelled) {
					setResult({ error: errorMessage(error_), key: readKey })
				}
			})
		return () => {
			cancelled = true
		}
	}, [api, id, readKey])

	const current = result?.key === readKey ? result : null
	if (current !== null && 'error' in current && current.error !== '') {
		return (
			<Notice tone="danger">
				{t('payload-video-streaming:playerError', { error: current.error })}
			</Notice>
		)
	}
	if (current === null || !('playback' in current)) {
		return (
			<div
				aria-busy="true"
				className="pvs-media"
				style={{ background: 'none', overflow: 'hidden' }}
			>
				<ShimmerEffect height="100%" width="100%" />
			</div>
		)
	}
	const { playback } = current
	if (!playback.urls) {
		return <Notice>{t('payload-video-streaming:playerNotAllowed')}</Notice>
	}
	const urls = playback.urls
	return (
		<div className="pvs-stack">
			{/* oxlint-disable-next-line react/iframe-missing-sandbox -- the provider's own player; a sandbox would break its scripts, storage and fullscreen */}
			<iframe
				allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
				allowFullScreen
				className="pvs-media"
				data-testid="video-player"
				loading="lazy"
				src={urls.iframe}
				title={t('payload-video-streaming:playerTitle')}
			/>
			<details className="pvs-disclosure">
				<summary>
					{playback.signed && typeof playback.expiresAt === 'string' && playback.expiresAt !== ''
						? t('payload-video-streaming:playbackUrlsSigned', {
								date: new Date(playback.expiresAt).toLocaleString(),
							})
						: t('payload-video-streaming:playbackUrls')}
				</summary>
				<ul className="pvs-list">
					{URL_KEYS.map(([key, label]) => {
						const url = urlOf(urls, key)
						return url === undefined ? null : (
							<li className="pvs-list__item pvs-list__item--two" key={key}>
								<span className="pvs-muted">{'key' in label ? t(label.key) : label.text}</span>
								<span className="pvs-actions" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
									<code style={{ minWidth: 0 }}>{url}</code>
									<CopyToClipboard
										successMessage={t('payload-video-streaming:copied')}
										value={url}
									/>
								</span>
							</li>
						)
					})}
				</ul>
			</details>
		</div>
	)
}
