'use client'

import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'

import { BulkUploader } from './BulkUploader.js'
import { Notice, PvsButton } from './ui.js'
import { Uploader } from './Uploader.js'
import { WebhookStatusPanel } from './WebhookStatusPanel.js'
import { usePluginApi } from './usePluginApi.js'

export type ListUploaderProps = { collectionSlug: string; defaultProvider?: string; providers?: ClientProviderInfo[] }

/** Shown above the videos list: quick upload and import-from-URL. */
export const ListUploader: React.FC<{ clientProps?: ListUploaderProps } & Partial<ListUploaderProps>> = (props) => {
  const { collectionSlug, defaultProvider, providers = [] } = { ...props.clientProps, ...props } as ListUploaderProps
  const provider = providers.find((p) => p.id === defaultProvider) ?? providers[0]
  const canImport = providers.some((p) => p.capabilities.importFromUrl)
  const { adminRoute, api } = usePluginApi(collectionSlug)
  const [mode, setMode] = useState<'bulk' | 'closed' | 'import' | 'upload'>('closed')
  const [bulk, setBulk] = useState<{ files: File[]; provider?: string }>({ files: [] })
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<null | string>(null)

  const open = (id: number | string) => window.location.assign(`${adminRoute}/collections/${collectionSlug}/${id}`)

  const providerName = providers.length > 1 ? 'your video provider' : (provider?.label ?? 'your video provider')

  return (
    <div className="pvs pvs-container pvs-card" data-testid="video-list-uploader" style={{ marginBottom: 'var(--pvs-space)' }}>
      <div className="pvs-row">
        <span className="pvs-muted">Videos upload straight from your browser to {providerName}.</span>
        <div className="pvs-actions">
          <PvsButton kind={mode === 'upload' || mode === 'bulk' ? 'secondary' : 'primary'} onClick={() => setMode(mode === 'upload' ? 'closed' : 'upload')} testId="video-open-upload">
            Upload video
          </PvsButton>
          {canImport && (
            <PvsButton onClick={() => setMode(mode === 'import' ? 'closed' : 'import')} testId="video-open-import">
              Import from URL
            </PvsButton>
          )}
        </div>
      </div>
      <WebhookStatusPanel api={api} />
      {mode === 'upload' && (
        <Uploader
          api={api}
          onComplete={(result) => open(result.id)}
          onFiles={(files, chosen) => {
            setBulk({ files, provider: chosen })
            setMode('bulk')
          }}
          provider={provider?.id}
          providers={providers}
        />
      )}
      {mode === 'bulk' && (
        <BulkUploader
          api={api}
          docHref={(id) => `${adminRoute}/collections/${collectionSlug}/${id}`}
          initialFiles={bulk.files}
          onClose={() => window.location.reload()}
          provider={bulk.provider}
        />
      )}
      {mode === 'import' && (
        <form
          className="pvs-actions"
          onSubmit={(e) => {
            e.preventDefault()
            setBusy(true)
            setError(null)
            api
              .importFromUrl(url, title || undefined, provider?.capabilities.importFromUrl ? provider.id : providers.find((p) => p.capabilities.importFromUrl)?.id)
              .then(({ doc }) => open(doc.id))
              .catch((err: Error) => setError(err.message))
              .finally(() => setBusy(false))
          }}
        >
          <input
            aria-label="Video URL"
            className="pvs-input"
            data-testid="video-import-url"
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/video.mp4"
            required
            style={{ flex: '3 1 18rem' }}
            type="url"
            value={url}
          />
          <input
            aria-label="Title"
            className="pvs-input"
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (optional)"
            style={{ flex: '1 1 10rem' }}
            value={title}
          />
          <PvsButton disabled={busy} kind="primary" testId="video-import-submit" type="submit">
            {busy ? 'Importing…' : 'Import'}
          </PvsButton>
        </form>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </div>
  )
}
