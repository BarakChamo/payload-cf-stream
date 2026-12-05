'use client'

/**
 * @description The "Viewing stats" field of the videos collection: the stats panel for the document
 * being edited.
 */
import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import React from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { StatsAdminSection, StatsRangeName } from '../core/stats.js'
import { numberOrNullish, stringOrUndefined } from './guards.js'
import { usePluginApi } from './usePluginApi.js'
import { VideoStatsPanel } from './VideoStatsPanel.js'

export interface VideoStatsFieldClientProps {
	collectionSlug: string
	defaultProvider?: string
	panel: { collapsed: boolean; defaultRange: StatsRangeName; sections: StatsAdminSection[] }
	providers?: ClientProviderInfo[]
}

export function VideoStatsField(
	props: { clientProps?: VideoStatsFieldClientProps } & Partial<VideoStatsFieldClientProps>,
): React.JSX.Element | null {
	const merged = { ...props.clientProps, ...props }
	const { defaultProvider, panel, providers = [] } = merged
	// `id` is null on some Payload versions before the first save.
	const docInfo: { id?: null | number | string } = useDocumentInfo()
	const { id } = docInfo
	const { api } = usePluginApi(merged.collectionSlug ?? '')
	const providerId =
		useFormFields(([fields]) => stringOrUndefined(fields.provider?.value)) ?? defaultProvider
	const ready = useFormFields(([fields]) => fields.readyToStream?.value)
	const duration = useFormFields(([fields]) => numberOrNullish(fields.duration?.value))
	const assetId = useFormFields(([fields]) => stringOrUndefined(fields.assetId?.value))
	const stats = providers.find((p) => p.id === providerId)?.capabilities.stats

	if (
		id === undefined ||
		id === null ||
		ready !== true ||
		stats === undefined ||
		stats === false ||
		panel === undefined
	) {
		return null
	}
	return (
		<div className="pvs pvs-container">
			<VideoStatsPanel
				api={api}
				collapsed={panel.collapsed}
				defaultRange={panel.defaultRange}
				duration={duration}
				historyDays={stats.historyDays}
				id={id}
				key={`${String(id)}-${assetId ?? ''}`}
				sections={panel.sections}
			/>
		</div>
	)
}
