'use client'

import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import React from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import { AudioTracksPanel } from './AudioTracksEditor.js'
import { stringOrUndefined } from './guards.js'
import { usePluginApi } from './usePluginApi.js'

export interface AudioTracksFieldClientProps {
	collectionSlug: string
	defaultProvider?: string
	providers?: ClientProviderInfo[]
	sourceCollection?: string
}

/**
 * @description The "Audio tracks" field of the videos collection: the panel for the document being
 * edited, once its video is ready.
 */
export function AudioTracksField(
	props: { clientProps?: AudioTracksFieldClientProps } & Partial<AudioTracksFieldClientProps>,
): React.JSX.Element | null {
	const merged = { ...props.clientProps, ...props }
	const { defaultProvider, providers = [], sourceCollection } = merged
	// `id` is null on some Payload versions before the first save.
	const docInfo: { id?: null | number | string } = useDocumentInfo()
	const { id } = docInfo
	const { api } = usePluginApi(merged.collectionSlug ?? '')
	const field = useFormFields(([fields]) => fields)
	const provider = providers.find(
		(p) => p.id === (stringOrUndefined(field.provider?.value) ?? defaultProvider),
	)
	const caps = provider?.capabilities.audioTracks
	if (
		id === undefined ||
		id === null ||
		field.readyToStream?.value !== true ||
		provider === undefined ||
		caps === undefined ||
		caps === false
	) {
		return null
	}
	return (
		<div className="pvs pvs-container">
			<AudioTracksPanel
				api={api}
				caps={caps}
				id={id}
				key={`${String(id)}-${stringOrUndefined(field.assetId?.value) ?? ''}`}
				providerLabel={provider.label}
				sourceCollection={sourceCollection}
			/>
		</div>
	)
}
