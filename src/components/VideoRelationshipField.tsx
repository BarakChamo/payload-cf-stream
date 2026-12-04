'use client'

import type { RelationshipFieldClientProps } from 'payload'

import { RelationshipField, useField } from '@payloadcms/ui'
import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'

import { PvsButton } from './ui.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'
import { useT } from './useT.js'

export type VideoRelationshipFieldClientProps = {
  /** Slug of the videos collection. */
  collectionSlug: string
  /** Providers to choose from when uploading (optional: the plugin's default provider is used). */
  providers?: ClientProviderInfo[]
}

type Id = number | string
type RelationValue = { relationTo: string; value: Id } | Id

/**
 * The admin input of `videoField()`: Payload's relationship picker, plus "Upload new video", which
 * uploads straight to the provider and selects the new video, without leaving the document.
 */
export const VideoRelationshipField: React.FC<
  { clientProps?: VideoRelationshipFieldClientProps } & Partial<VideoRelationshipFieldClientProps> & RelationshipFieldClientProps
> = (props) => {
  const { clientProps, collectionSlug: slugProp, field, path: pathProp, providers: providersProp, readOnly } = props
  const collectionSlug = slugProp ?? clientProps?.collectionSlug ?? 'videos'
  const providers = providersProp ?? clientProps?.providers
  const path = pathProp ?? (field as { name?: string })?.name ?? ''
  const { setValue, value } = useField<null | RelationValue | RelationValue[]>({ path })
  const { api } = usePluginApi(collectionSlug)
  const t = useT()
  const [open, setOpen] = useState(false)
  const [uploaded, setUploaded] = useState(false)

  const hasMany = Boolean((field as { hasMany?: boolean })?.hasMany)
  const polymorphic = Array.isArray((field as { relationTo?: unknown })?.relationTo)
  const disabled = Boolean(readOnly || (field as { admin?: { readOnly?: boolean } })?.admin?.readOnly)

  const select = (id: Id) => {
    const entry: RelationValue = polymorphic ? { relationTo: collectionSlug, value: id } : id
    if (hasMany) {
      const current = Array.isArray(value) ? value : value ? [value] : []
      setValue([...current, entry])
    } else {
      setValue(entry)
    }
  }

  return (
    <div className="pvs pvs-container pvs-relationship" data-testid="video-relationship-field">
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
                <PvsButton onClick={() => setOpen(false)}>{t('payload-video-streaming:cancel')}</PvsButton>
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
                <span className="pvs-muted" role="status">
                  {t('payload-video-streaming:relationshipUploaded')}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
