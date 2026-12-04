'use client'

/** The "Viewing stats" field of the videos collection: the stats panel for the document being edited. */
import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import React from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { StatsAdminSection, StatsRangeName } from '../core/stats.js'

import { usePluginApi } from './usePluginApi.js'
import { VideoStatsPanel } from './VideoStatsPanel.js'

export type VideoStatsFieldClientProps = {
  collectionSlug: string
  defaultProvider?: string
  panel: { collapsed: boolean; defaultRange: StatsRangeName; sections: StatsAdminSection[] }
  providers?: ClientProviderInfo[]
}

export const VideoStatsField: React.FC<{ clientProps?: VideoStatsFieldClientProps } & Partial<VideoStatsFieldClientProps>> = (props) => {
  const { collectionSlug, defaultProvider, panel, providers = [] } = { ...props.clientProps, ...props } as VideoStatsFieldClientProps
  const { id } = useDocumentInfo()
  const { api } = usePluginApi(collectionSlug)
  const providerId = useFormFields(([fields]) => fields.provider?.value as string | undefined) ?? defaultProvider
  const ready = useFormFields(([fields]) => fields.readyToStream?.value as boolean | undefined)
  const duration = useFormFields(([fields]) => fields.duration?.value as null | number | undefined)
  const assetId = useFormFields(([fields]) => fields.assetId?.value as string | undefined)
  const stats = providers.find((p) => p.id === providerId)?.capabilities.stats

  if (id === undefined || id === null || !ready || !stats || !panel) {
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
