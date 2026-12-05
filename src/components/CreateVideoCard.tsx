'use client'

import React from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { PluginApi } from './api.js'
import { Uploader } from './Uploader.js'
import { useT } from './useT.js'

/** @description The create view of a video document: upload first, then open the created document. */
export function CreateVideoCard({
	adminRoute,
	api,
	collectionSlug,
	defaultProvider,
	providers,
	watermarks,
}: {
	adminRoute: string
	api: PluginApi
	collectionSlug: string
	defaultProvider: string | undefined
	providers: ClientProviderInfo[]
	watermarks: boolean | undefined
}): React.JSX.Element {
	const t = useT()
	return (
		<div className="pvs pvs-container pvs-card" data-testid="video-video-field">
			<h3 className="pvs-title">{t('payload-video-streaming:videoHeading')}</h3>
			<Uploader
				api={api}
				onComplete={(result) => {
					globalThis.location.assign(`${adminRoute}/collections/${collectionSlug}/${result.id}`)
				}}
				provider={defaultProvider}
				providers={providers}
				watermarks={watermarks}
			/>
			<span className="pvs-muted">{t('payload-video-streaming:uploadCreatesDocument')}</span>
		</div>
	)
}
