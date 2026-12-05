'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { Downloads, DownloadState, DownloadType } from '../core/provider.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'
import { stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'

const LABELS = {
	audio: 'payload-video-streaming:downloadAudio',
	default: 'payload-video-streaming:downloadVideo',
} as const

const DEFAULT_TYPES: readonly DownloadType[] = ['default', 'audio']

/** @description Enables / removes MP4 and audio-only downloads and shows their progress. */
export function DownloadsPanel({
	id,
	api,
	types = DEFAULT_TYPES,
}: {
	api: PluginApi
	id: number | string
	types?: readonly DownloadType[]
}): React.JSX.Element {
	const t = useT()
	const [downloads, setDownloads] = useState<Downloads | null>(null)
	const [busy, setBusy] = useState(false)
	// Separate so a background refresh can't hide the error of an action the user just took.
	const [loadError, setLoadError] = useState<null | string>(null)
	const [actionError, setActionError] = useState<null | string>(null)
	const error = actionError ?? loadError

	const load = useCallback(
		async () =>
			api.downloads(id).then(
				({ downloads: d }) => {
					setDownloads(d)
					setLoadError(null)
				},
				(error_: unknown) => {
					setLoadError(errorMessage(error_))
				},
			),
		[api, id],
	)

	useEffect(() => {
		void load()
	}, [load])

	useEffect(() => {
		// The values come from the server and may be null.
		const processing =
			downloads !== null &&
			Object.values(downloads).some(
				(d: DownloadState | null | undefined) => d?.status === 'processing',
			)
		// Clearing an undefined timer is a no-op, so every run returns the same cleanup.
		const timer = processing
			? setTimeout(() => {
					void load()
				}, 3000)
			: undefined
		return () => {
			clearTimeout(timer)
		}
	}, [downloads, load])

	const run = async (fn: () => Promise<unknown>) => {
		setBusy(true)
		setActionError(null)
		try {
			await fn()
			await load()
		} catch (error_) {
			setActionError(errorMessage(error_))
		}
		setBusy(false)
	}

	return (
		<section className="pvs-section" data-testid="video-downloads">
			<h4 className="pvs-subtitle">{t('payload-video-streaming:downloads')}</h4>
			{downloads === null ? (
				<span className="pvs-muted">{t('payload-video-streaming:loading')}</span>
			) : (
				<ul className="pvs-list">
					{types.map((type) => {
						const d = downloads[type]
						return (
							<li className="pvs-list__item" key={type}>
								<span>{t(LABELS[type])}</span>
								<span>
									{d ? (
										<StatusPill
											status={d.status === 'processing' ? 'queued' : d.status}
											testId={`video-download-${type}`}
										>
											{stateText(t, d.status)}
											{d.status === 'processing' && typeof d.percent === 'number'
												? ` ${Math.round(d.percent)}%`
												: ''}
										</StatusPill>
									) : (
										<span className="pvs-muted">{t('payload-video-streaming:downloadOff')}</span>
									)}
								</span>
								<span className="pvs-actions pvs-actions--end">
									{d?.status === 'ready' && typeof d.url === 'string' && d.url !== '' && (
										<a href={d.url} rel="noreferrer" target="_blank">
											{t('payload-video-streaming:downloadOpen')}
										</a>
									)}
									{d ? (
										<PvsButton
											disabled={busy}
											onClick={() => {
												void run(async () => api.deleteDownload(id, type))
											}}
										>
											{t('payload-video-streaming:downloadRemove')}
										</PvsButton>
									) : (
										<PvsButton
											disabled={busy}
											onClick={() => {
												void run(async () => api.createDownload(id, type))
											}}
											testId={`video-enable-${type}`}
										>
											{t('payload-video-streaming:downloadEnable')}
										</PvsButton>
									)}
								</span>
							</li>
						)
					})}
				</ul>
			)}
			{error !== null && error !== '' && <Notice tone="danger">{error}</Notice>}
			<span className="pvs-muted">{t('payload-video-streaming:downloadsSignedHint')}</span>
		</section>
	)
}
