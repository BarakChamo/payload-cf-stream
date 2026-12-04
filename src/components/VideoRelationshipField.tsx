'use client'

import type { RelationshipFieldClientProps } from 'payload'

import { RelationshipField, useField } from '@payloadcms/ui'
import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'

import { styles } from './styles.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'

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
  const [open, setOpen] = useState(false)
  const [uploaded, setUploaded] = useState<null | string>(null)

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
    <div data-testid="video-relationship-field">
      <RelationshipField {...props} />
      {!disabled && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 24, marginTop: -12 }}>
          {open ? (
            <div style={{ ...styles.card, marginBottom: 0 }}>
              <Uploader
                api={api}
                label="Upload a new video"
                onComplete={(result) => {
                  select(result.id)
                  setOpen(false)
                  setUploaded('Uploaded. The video is selected and will play once the provider has processed it.')
                }}
                providers={providers}
              />
              <div>
                <button onClick={() => setOpen(false)} style={styles.button} type="button">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div style={styles.actions}>
              <button
                data-testid="video-relationship-upload"
                onClick={() => {
                  setUploaded(null)
                  setOpen(true)
                }}
                style={styles.button}
                type="button"
              >
                Upload new video
              </button>
              {uploaded && (
                <span role="status" style={styles.muted}>
                  {uploaded}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
