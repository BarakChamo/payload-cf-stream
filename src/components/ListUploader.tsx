'use client'

import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'

import { BulkUploader } from './BulkUploader.js'
import { styles } from './styles.js'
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

  return (
    <div data-testid="video-list-uploader" style={{ ...styles.card, marginBottom: 16 }}>
      <div style={styles.row}>
        <span style={styles.muted}>
          Videos are uploaded directly to {providers.length > 1 ? 'your video provider' : (provider?.label ?? 'your video provider')}.
        </span>
        <div style={styles.actions}>
          <button
            data-testid="video-open-upload"
            onClick={() => setMode(mode === 'upload' ? 'closed' : 'upload')}
            style={styles.button}
            type="button"
          >
            Upload video
          </button>
          {canImport && (
            <button
              data-testid="video-open-import"
              onClick={() => setMode(mode === 'import' ? 'closed' : 'import')}
              style={styles.button}
              type="button"
            >
              Import from URL
            </button>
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
          style={styles.actions}
        >
          <input
            aria-label="Video URL"
            data-testid="video-import-url"
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/video.mp4"
            required
            style={{ ...styles.input, flex: '1 1 320px' }}
            type="url"
            value={url}
          />
          <input
            aria-label="Title"
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Title (optional)"
            style={{ ...styles.input, flex: '0 1 200px' }}
            value={title}
          />
          <button data-testid="video-import-submit" disabled={busy} style={styles.button} type="submit">
            {busy ? 'Importing…' : 'Import'}
          </button>
        </form>
      )}
      {error && (
        <span role="alert" style={styles.error}>
          {error}
        </span>
      )}
    </div>
  )
}
