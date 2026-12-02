'use client'

import React, { useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'

import { formatBytes, styles } from './styles.js'
import { useVideoUpload } from './useVideoUpload.js'

export type UploaderProps = {
  api: PluginApi
  /** Replace the video of this document instead of creating a new one. */
  id?: number | string
  label?: string
  onComplete: (result: CreateUploadResult) => void
  /** Configured providers. With more than one (and no `id`), editors choose where to upload. */
  providers?: ClientProviderInfo[]
  /** Preselected provider id. */
  provider?: string
}

/** Drag & drop / file picker that uploads straight to the provider with progress, pause/resume and cancel. */
export const Uploader: React.FC<UploaderProps> = ({ id, api, label = 'Upload a video', onComplete, provider, providers = [] }) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [chosen, setChosen] = useState(provider ?? providers[0]?.id)
  const { cancel, pause, reset, resume, start, state } = useVideoUpload(api)

  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return
    }
    if (file.type && !file.type.startsWith('video/') && !file.type.startsWith('audio/')) {
      // Providers reject non-video files after upload; warn early but still allow (some containers have no mime type).
      if (!window.confirm(`"${file.name}" does not look like a video (${file.type}). Upload anyway?`)) {
        return
      }
    }
    const result = await start(file, { id, provider: id === undefined ? chosen : undefined })
    if (result) {
      onComplete(result)
    }
  }

  if (state.phase === 'uploading' || state.phase === 'preparing') {
    const pct = state.phase === 'uploading' && state.total ? (state.loaded / state.total) * 100 : 0
    return (
      <div data-testid="video-upload-progress" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={styles.row}>
          <span>
            {state.phase === 'preparing'
              ? 'Preparing upload…'
              : `${state.paused ? 'Paused' : 'Uploading'} — ${formatBytes(state.loaded)} / ${formatBytes(state.total)} (${pct.toFixed(0)}%)`}
          </span>
          {state.phase === 'uploading' && (
            <div style={styles.actions}>
              {state.result.upload.protocol !== 'post' &&
                (state.paused ? (
                  <button onClick={resume} style={styles.button} type="button">
                    Resume
                  </button>
                ) : (
                  <button onClick={pause} style={styles.button} type="button">
                    Pause
                  </button>
                ))}
              <button onClick={cancel} style={styles.button} type="button">
                Cancel
              </button>
            </div>
          )}
        </div>
        <div style={styles.progressOuter}>
          <div style={styles.progressInner(pct)} />
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {id === undefined && providers.length > 1 && (
        <label style={styles.actions}>
          <span style={styles.muted}>Upload to</span>
          <select
            data-testid="video-provider-select"
            onChange={(e) => setChosen(e.target.value)}
            style={styles.input}
            value={chosen}
          >
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div
        data-testid="video-dropzone"
        onClick={() => inputRef.current?.click()}
        onDragLeave={() => setDragging(false)}
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          void handleFile(e.dataTransfer.files[0])
        }}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
        role="button"
        style={styles.dropzone(dragging)}
        tabIndex={0}
      >
        <strong>{label}</strong>
        <span style={styles.muted}>Drag & drop a video file here, or click to browse. Large files upload resumably.</span>
        <input
          accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.avi,.flv,.mpg,.mpeg,.mxf,.ts,.lxf,.gxf,.3gp,.ogg"
          data-testid="video-file-input"
          hidden
          onChange={(e) => {
            void handleFile(e.target.files?.[0])
            e.target.value = ''
          }}
          ref={inputRef}
          type="file"
        />
      </div>
      {state.phase === 'error' && (
        <div style={styles.row}>
          <span role="alert" style={styles.error}>
            {state.error}
          </span>
          <button onClick={reset} style={styles.button} type="button">
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}
