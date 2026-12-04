'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'

import type { CreateUploadResult, VideoDoc } from '../types.js'

import { createPluginApi } from '../components/api.js'
import { uploadVideoFile, type VideoUploadController } from '../components/uploadFile.js'
import { useVideoStatus } from './useVideoStatus.js'

export type VideoUploaderState =
  | { doc: null | VideoDoc; id: number | string; phase: 'processing' }
  | { doc: VideoDoc; id: number | string; phase: 'ready' }
  | { error: string; id?: number | string; phase: 'error' }
  | { canPause: boolean; loaded: number; paused: boolean; phase: 'uploading'; total: number }
  | { phase: 'idle' }

export type VideoUploaderControls = {
  cancel(): void
  pause(): void
  /** Back to an empty form, for another upload. */
  reset(): void
  resume(): void
}

export type VideoUploaderProps = {
  /** `accept` of the file input. Default: video files. */
  accept?: string
  /** REST API base. Default `/api`. */
  apiRoute?: string
  /** Replace a custom UI: receives the state and controls (the form still handles file picking). */
  children?: (state: VideoUploaderState, controls: VideoUploaderControls) => React.ReactNode
  className?: string
  /** Default `videos`. */
  collectionSlug?: string
  /**
   * Refuse larger files in the browser, before anything is uploaded. Mirror `upload.maxFileSize`
   * (the server enforces it either way).
   */
  maxFileSize?: number
  /** The upload failed, or the provider couldn't process the video. */
  onError?: (error: string) => void
  /** The video finished processing and can be played. */
  onReady?: (doc: VideoDoc) => void
  /** The file reached the provider; processing starts. */
  onUploaded?: (result: CreateUploadResult) => void
  /** Provider id. Default: the plugin's default provider. */
  provider?: string
  /** Show a title input. Default true (the file name is used when it's left empty). */
  showTitle?: boolean
  /** Poll with `POST /:id/sync` while processing (see `useVideoStatus`). Default false. */
  sync?: boolean
}

const formatMB = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

/**
 * An upload form for your site's frontend, e.g. members uploading their own videos: pick a file,
 * optionally a title, then follow the upload and the provider's processing until the video is ready.
 * Uses the logged-in user's session, so collection access and the plugin's upload rules apply.
 * Unstyled: target the `pvs-uploader*` class names or `data-phase`, or render your own UI with `children`.
 */
export const VideoUploader: React.FC<VideoUploaderProps> = ({
  accept = 'video/*',
  apiRoute = '/api',
  children,
  className,
  collectionSlug = 'videos',
  maxFileSize,
  onError,
  onReady,
  onUploaded,
  provider,
  showTitle = true,
  sync = false,
}) => {
  const api = useMemo(() => createPluginApi(apiRoute, collectionSlug), [apiRoute, collectionSlug])
  const [state, setState] = useState<VideoUploaderState>({ phase: 'idle' })
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const controller = useRef<null | VideoUploadController>(null)
  const processingId = state.phase === 'processing' ? state.id : null
  const status = useVideoStatus(processingId, { apiRoute, collectionSlug, sync })
  const callbacks = useRef({ onError, onReady, onUploaded })
  callbacks.current = { onError, onReady, onUploaded }

  // Settle once the polled document is ready or failed. While processing, the doc comes from `status`.
  useEffect(() => {
    if (processingId === null || !status.doc) {
      return
    }
    if (status.status === 'ready') {
      setState({ doc: status.doc, id: processingId, phase: 'ready' })
      callbacks.current.onReady?.(status.doc)
    } else if (status.status === 'error') {
      const message = status.doc.error?.message || 'The video could not be processed'
      setState({ error: message, id: processingId, phase: 'error' })
      callbacks.current.onError?.(message)
    }
  }, [processingId, status.doc, status.status])

  const view: VideoUploaderState = state.phase === 'processing' ? { ...state, doc: status.doc } : state

  useEffect(() => () => controller.current?.cancel(), [])

  const fail = (error: string) => {
    setState({ error, phase: 'error' })
    callbacks.current.onError?.(error)
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!file) {
      return
    }
    if (maxFileSize !== undefined && file.size > maxFileSize) {
      fail(`This file is ${formatMB(file.size)}; the limit is ${formatMB(maxFileSize)}.`)
      return
    }
    setState({ canPause: false, loaded: 0, paused: false, phase: 'uploading', total: file.size })
    const upload = uploadVideoFile(
      api,
      file,
      { provider, title: title.trim() || undefined },
      {
        onCreated: (result) =>
          setState((prev) => (prev.phase === 'uploading' ? { ...prev, canPause: result.upload.protocol !== 'post' } : prev)),
        onProgress: (loaded, total) => setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev)),
      },
    )
    controller.current = upload
    try {
      const result = await upload.done
      callbacks.current.onUploaded?.(result)
      setState({ doc: null, id: result.id, phase: 'processing' })
    } catch (err) {
      fail((err as Error).message || 'Upload failed')
    } finally {
      controller.current = null
    }
  }

  const controls: VideoUploaderControls = {
    cancel: () => controller.current?.cancel(),
    pause: () => {
      controller.current?.pause()
      setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: true } : prev))
    },
    reset: () => {
      setFile(null)
      setTitle('')
      setState({ phase: 'idle' })
    },
    resume: () => {
      controller.current?.resume()
      setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: false } : prev))
    },
  }

  const busy = state.phase === 'uploading' || state.phase === 'processing'

  return (
    <form className={['pvs-uploader', className].filter(Boolean).join(' ')} data-phase={view.phase} onSubmit={submit}>
      {state.phase === 'idle' || state.phase === 'error' ? (
        <>
          <input
            accept={accept}
            aria-label="Video file"
            className="pvs-uploader-file"
            name="file"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            required
            type="file"
          />
          {showTitle && (
            <input
              aria-label="Title"
              className="pvs-uploader-title"
              name="title"
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title (optional)"
              value={title}
            />
          )}
          <button className="pvs-uploader-submit" disabled={!file || busy} type="submit">
            Upload
          </button>
        </>
      ) : null}
      {children ? children(view, controls) : <DefaultStatus controls={controls} state={view} />}
    </form>
  )
}

const DefaultStatus: React.FC<{ controls: VideoUploaderControls; state: VideoUploaderState }> = ({ controls, state }) => {
  switch (state.phase) {
    case 'error':
      return (
        <p className="pvs-uploader-error" role="alert">
          {state.error}
        </p>
      )
    case 'processing':
      return (
        <p className="pvs-uploader-status" role="status">
          Uploaded. Processing{state.doc?.progress ? ` (${Math.round(state.doc.progress)}%)` : ''}…
        </p>
      )
    case 'ready':
      return (
        <div className="pvs-uploader-status" role="status">
          <p>Your video is ready.</p>
          <button onClick={controls.reset} type="button">
            Upload another
          </button>
        </div>
      )
    case 'uploading': {
      const pct = state.total ? Math.round((state.loaded / state.total) * 100) : 0
      return (
        <div className="pvs-uploader-status" role="status">
          <progress max={100} value={pct} />
          <span>
            {state.paused ? 'Paused' : 'Uploading'} {pct}%
          </span>
          {state.canPause && (
            <button onClick={state.paused ? controls.resume : controls.pause} type="button">
              {state.paused ? 'Resume' : 'Pause'}
            </button>
          )}
          <button onClick={controls.cancel} type="button">
            Cancel
          </button>
        </div>
      )
    }
    default:
      return null
  }
}
