'use client'

import React from 'react'

import type { ProviderCapabilities } from '../core/provider.js'
import type { VideoDoc } from '../types.js'
import type { PluginApi } from './api.js'
import { CaptionsManager } from './CaptionsManager.js'
import { DownloadsPanel } from './DownloadsPanel.js'
import { Notice, withCode } from './ui.js'
import { useT } from './useT.js'
import { VideoFacts } from './VideoFacts.js'
import { Player } from './VideoFieldPlayer.js'

/**
 * @description What a video document shows below its status: the player and facts once ready, the
 * library signing notice, and the captions and downloads panels its provider supports.
 */
export function VideoReadyPanels({
	api,
	caps,
	id,
	info,
	providerLabel,
	providerName,
	ready,
	uid,
}: {
	api: PluginApi
	caps: ProviderCapabilities | undefined
	id: number | string
	info: Partial<VideoDoc>
	/** @description The provider's label, or a generic name when unknown. */
	providerLabel: string
	/** @description The provider's label, when known. */
	providerName: string | undefined
	ready: boolean
	uid: string | undefined
}): React.JSX.Element {
	const t = useT()
	const captions =
		ready && caps?.captions !== undefined && caps.captions !== false ? caps.captions : null
	const downloads =
		ready && caps?.downloads !== undefined && caps.downloads !== false ? caps.downloads : null
	return (
		<>
			{ready && (
				<Player api={api} id={id} refreshKey={`${uid}-${String(info.signedPlayback ?? '')}`} />
			)}

			{ready && <VideoFacts info={info} providerLabel={providerName} uid={uid} />}

			{caps?.signedPlayback === 'library' && (
				<Notice testId="video-library-signing">
					{withCode(
						t(
							info.signedPlayback === true
								? 'payload-video-streaming:signedLibraryOn'
								: 'payload-video-streaming:signedLibraryOff',
							{ provider: providerLabel },
						),
					)}
				</Notice>
			)}

			{captions !== null && (
				<CaptionsManager
					api={api}
					canGenerate={captions.generate}
					canUpload={captions.upload}
					id={id}
					key={`captions-${uid}`}
				/>
			)}
			{downloads?.managed === 'video' && (
				<DownloadsPanel api={api} id={id} key={`downloads-${uid}`} types={downloads.types} />
			)}
			{downloads?.managed === 'library' && (
				<section className="pvs-section">
					<h4 className="pvs-subtitle">{t('payload-video-streaming:downloads')}</h4>
					<span className="pvs-muted">
						{t('payload-video-streaming:downloadsLibrary', { provider: providerLabel })}
					</span>
				</section>
			)}
		</>
	)
}
