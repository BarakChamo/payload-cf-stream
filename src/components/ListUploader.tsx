'use client'

import React, { useState } from 'react'

import { styles } from './styles.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'

export type ListUploaderProps = { collectionSlug: string }

/** Shown above the videos list: quick upload and import-from-URL. */
export const ListUploader: React.FC<{ clientProps?: ListUploaderProps } & Partial<ListUploaderProps>> = (props) => {
  const { collectionSlug } = { ...props.clientProps, ...props } as ListUploaderProps
  const { adminRoute, api } = usePluginApi(collectionSlug)
  const [mode, setMode] = useState<'closed' | 'import' | 'upload'>('closed')
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<null | string>(null)

  const open = (id: number | string) => window.location.assign(`${adminRoute}/collections/${collectionSlug}/${id}`)

  return (
    <div data-testid="cf-stream-list-uploader" style={{ ...styles.card, marginBottom: 16 }}>
      <div style={styles.row}>
        <span style={styles.muted}>Videos are uploaded directly to Cloudflare Stream.</span>
        <div style={styles.actions}>
          <button
            data-testid="cf-stream-open-upload"
            onClick={() => setMode(mode === 'upload' ? 'closed' : 'upload')}
            style={styles.button}
            type="button"
          >
            Upload video
          </button>
          <button
            data-testid="cf-stream-open-import"
            onClick={() => setMode(mode === 'import' ? 'closed' : 'import')}
            style={styles.button}
            type="button"
          >
            Import from URL
          </button>
        </div>
      </div>
      {mode === 'upload' && <Uploader api={api} onComplete={(result) => open(result.id)} />}
      {mode === 'import' && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setBusy(true)
            setError(null)
            api
              .importFromUrl(url, title || undefined)
              .then(({ doc }) => open(doc.id))
              .catch((err: Error) => setError(err.message))
              .finally(() => setBusy(false))
          }}
          style={styles.actions}
        >
          <input
            aria-label="Video URL"
            data-testid="cf-stream-import-url"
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
          <button data-testid="cf-stream-import-submit" disabled={busy} style={styles.button} type="submit">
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
