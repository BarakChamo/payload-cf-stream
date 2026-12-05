'use client'

import React from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { PluginApi } from './api.js'
import { PvsButton } from './ui.js'
import { Uploader } from './Uploader.js'
import { useT } from './useT.js'

/** @description Uploading the video of a saved document: its first one, or a replacement. */
export function UploadVideoCard({
	api,
	id,
	onCancel,
	onComplete,
	providerId,
	providers,
	replacing,
	watermark,
	watermarks,
}: {
	api: PluginApi
	id: number | string
	onCancel: () => void
	onComplete: () => void
	providerId: string | undefined
	providers: ClientProviderInfo[]
	replacing: boolean
	watermark: null | number | string | undefined
	watermarks: boolean | undefined
}): React.JSX.Element {
	const t = useT()
	return (
		<div className="pvs pvs-container pvs-card" data-testid="video-video-field">
			<div className="pvs-row">
				<h3 className="pvs-title">
					{replacing
						? t('payload-video-streaming:replaceVideo')
						: t('payload-video-streaming:videoHeading')}
				</h3>
				{replacing && (
					<PvsButton onClick={onCancel}>{t('payload-video-streaming:cancel')}</PvsButton>
				)}
			</div>
			<Uploader
				api={api}
				id={id}
				label={
					replacing
						? t('payload-video-streaming:uploadReplacement')
						: t('payload-video-streaming:uploadVideoLabel')
				}
				onComplete={onComplete}
				provider={providerId}
				providers={providers}
				watermark={watermark}
				watermarks={watermarks}
			/>
		</div>
	)
}
