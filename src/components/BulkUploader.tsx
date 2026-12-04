'use client'

import React, { useEffect, useRef, useState } from 'react'

import type { PluginApi } from './api.js'

import { formatBytes, styles } from './styles.js'
import { type QueuedUpload, useUploadQueue } from './useUploadQueue.js'

export type BulkUploaderProps = {
  api: PluginApi
  /** Uploads running at once. Default 3. */
  concurrency?: number
  /** Link target for a finished upload, e.g. its admin edit view. */
  docHref?: (id: number | string) => string
  /** Files to start with (e.g. the ones dropped on a single-file uploader). */
  initialFiles?: File[]
  onClose?: () => void
  /** Provider id for the new documents. */
  provider?: string
}

const STATUS: Record<QueuedUpload['status'], string> = {
  cancelled: 'Cancelled',
  done: 'Uploaded, processing',
  error: 'Failed',
  paused: 'Paused',
  queued: 'Waiting',
  uploading: 'Uploading',
}

/** Several files at once: a queue with per-file progress, pause, cancel and retry. */
export const BulkUploader: React.FC<BulkUploaderProps> = ({ api, concurrency, docHref, initialFiles, onClose, provider }) => {
  const queue = useUploadQueue(api, { concurrency, provider })
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (!started.current && initialFiles?.length) {
      started.current = true
      queue.add(initialFiles)
    }
  }, [initialFiles, queue])

  const running = queue.items.filter((i) => ['paused', 'queued', 'uploading'].includes(i.status)).length
  const done = queue.items.filter((i) => i.status === 'done').length

  return (
    <div data-testid="video-bulk-uploader" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div
        data-testid="video-bulk-dropzone"
        onClick={() => inputRef.current?.click()}
        onDragLeave={() => setDragging(false)}
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          queue.add(e.dataTransfer.files)
        }}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && inputRef.current?.click()}
        role="button"
        style={{ ...styles.dropzone(dragging), padding: 16 }}
        tabIndex={0}
      >
        <span style={styles.muted}>Drop more videos here, or click to add files. Each becomes its own video.</span>
        <input
          accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.avi,.flv,.mpg,.mpeg,.mxf,.ts,.lxf,.gxf,.3gp,.ogg"
          data-testid="video-bulk-file-input"
          hidden
          multiple
          onChange={(e) => {
            if (e.target.files) {
              queue.add(e.target.files)
            }
            e.target.value = ''
          }}
          ref={inputRef}
          type="file"
        />
      </div>
      <table style={styles.table}>
        <tbody>
          {queue.items.map((item) => {
            const pct = item.total ? (item.loaded / item.total) * 100 : 0
            const id = item.result?.id
            return (
              <tr data-status={item.status} data-testid="video-bulk-item" key={item.key}>
                <td style={{ ...styles.td, maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {id !== undefined && docHref && item.status === 'done' ? <a href={docHref(id)}>{item.file.name}</a> : item.file.name}
                  <div style={styles.muted}>{formatBytes(item.file.size)}</div>
                </td>
                <td style={{ ...styles.td, width: '40%' }}>
                  <div style={styles.muted}>
                    {STATUS[item.status]}
                    {(item.status === 'uploading' || item.status === 'paused') && ` · ${pct.toFixed(0)}%`}
                  </div>
                  {(item.status === 'uploading' || item.status === 'paused') && (
                    <div style={styles.progressOuter}>
                      <div style={styles.progressInner(pct)} />
                    </div>
                  )}
                  {item.error && (
                    <span role="alert" style={styles.error}>
                      {item.error}
                    </span>
                  )}
                </td>
                <td style={{ ...styles.td, textAlign: 'right' }}>
                  <div style={{ ...styles.actions, justifyContent: 'flex-end' }}>
                    {item.status === 'uploading' && item.result && item.result.upload.protocol !== 'post' && (
                      <button onClick={() => queue.pause(item.key)} style={styles.button} type="button">
                        Pause
                      </button>
                    )}
                    {item.status === 'paused' && (
                      <button onClick={() => queue.resume(item.key)} style={styles.button} type="button">
                        Resume
                      </button>
                    )}
                    {['paused', 'queued', 'uploading'].includes(item.status) && (
                      <button onClick={() => queue.cancel(item.key)} style={styles.button} type="button">
                        Cancel
                      </button>
                    )}
                    {(item.status === 'error' || item.status === 'cancelled') && (
                      <button onClick={() => queue.retry(item.key)} style={styles.button} type="button">
                        Retry
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <div style={styles.row}>
        <span data-testid="video-bulk-summary" style={styles.muted}>
          {done} of {queue.items.length} uploaded{running ? ` · ${running} in progress` : ''}
        </span>
        <div style={styles.actions}>
          <button onClick={queue.clearFinished} style={styles.button} type="button">
            Clear finished
          </button>
          {onClose && (
            <button disabled={running > 0} onClick={onClose} style={styles.button} type="button">
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
