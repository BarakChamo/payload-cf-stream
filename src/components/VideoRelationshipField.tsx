'use client'

import { RelationshipField, useField } from '@payloadcms/ui'
import type { RelationshipFieldClientProps } from 'payload'
import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import { PvsButton } from './ui.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'
import { useT } from './useT.js'

export interface VideoRelationshipFieldClientProps {
	/** @description Slug of the videos collection. */
	collectionSlug: string
	/**
	 * @description Providers to choose from when uploading (optional: the plugin's default provider
	 * is used).
	 */
	providers?: ClientProviderInfo[]
}

type Id = number | string
type RelationValue = { relationTo: string; value: Id } | Id

/**
 * @description The field props read here, as optional: their presence differs across Payload
 * versions and field variants.
 */
interface LooseFieldProps {
	field?: {
		admin?: { readOnly?: boolean }
		hasMany?: boolean
		name?: string
		relationTo?: unknown
	}
	path?: string
	readOnly?: boolean
}

/**
 * @description The admin input of `videoField()`: Payload's relationship picker, plus "Upload new video", which
 * uploads straight to the provider and selects the new video, without leaving the document.
 */
export function VideoRelationshipField(
	props: {
		clientProps?: VideoRelationshipFieldClientProps
	} & Partial<VideoRelationshipFieldClientProps> &
		RelationshipFieldClientProps,
): React.JSX.Element {
	const { clientProps, collectionSlug: slugProp, providers: providersProp } = props
	const loose: LooseFieldProps = props
	const { field } = loose
	const collectionSlug = slugProp ?? clientProps?.collectionSlug ?? 'videos'
	const providers = providersProp ?? clientProps?.providers
	const path = loose.path ?? field?.name ?? ''
	const { setValue, value } = useField<null | RelationValue | RelationValue[] | undefined>({ path })
	const { api } = usePluginApi(collectionSlug)
	const t = useT()
	const [open, setOpen] = useState(false)
	const [uploaded, setUploaded] = useState(false)

	const hasMany = field?.hasMany === true
	const polymorphic = Array.isArray(field?.relationTo)
	const disabled = loose.readOnly === true || field?.admin?.readOnly === true

	const select = (id: Id) => {
		const entry: RelationValue = polymorphic ? { relationTo: collectionSlug, value: id } : id
		if (hasMany) {
			let current: RelationValue[] = []
			if (Array.isArray(value)) {
				current = value
			} else if (value !== null && value !== undefined && value !== '' && value !== 0) {
				current = [value]
			}
			setValue([...current, entry])
		} else {
			setValue(entry)
		}
	}

	return (
		<div className="pvs pvs-container pvs-relationship" data-testid="video-relationship-field">
			{/* oxlint-disable-next-line react/jsx-props-no-spreading -- forwards Payload's field props to its own input unchanged */}
			<RelationshipField {...props} />
			{!disabled && (
				<div className="pvs-relationship__upload pvs-stack">
					{open ? (
						<div className="pvs-card">
							<Uploader
								api={api}
								label={t('payload-video-streaming:relationshipUploadLabel')}
								onComplete={(result) => {
									select(result.id)
									setOpen(false)
									setUploaded(true)
								}}
								providers={providers}
							/>
							<div className="pvs-actions">
								<PvsButton
									onClick={() => {
										setOpen(false)
									}}
								>
									{t('payload-video-streaming:cancel')}
								</PvsButton>
							</div>
						</div>
					) : (
						<div className="pvs-actions">
							<PvsButton
								onClick={() => {
									setUploaded(false)
									setOpen(true)
								}}
								testId="video-relationship-upload"
							>
								{t('payload-video-streaming:relationshipUpload')}
							</PvsButton>
							{uploaded && (
								<output className="pvs-muted">
									{t('payload-video-streaming:relationshipUploaded')}
								</output>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	)
}
