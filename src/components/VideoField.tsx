'use client'

import { useDocumentInfo, useForm, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { CFStreamPlayback, CFStreamVideoDoc } from '../types.js'
import type { PluginApi } from './api.js'

import { CaptionsManager } from './CaptionsManager.js'
import { DownloadsPanel } from './DownloadsPanel.js'
import { formatBytes, formatDuration, STATUS_TEXT, statusTone, styles } from './styles.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'

export type VideoFieldClientProps = {
  collectionSlug: string
  directUploadMaxBytes?: number
  /** How often to poll while Cloudflare is processing, in ms. */
  pollIntervalMs?: number
  tusChunkSize?: number
}

const FIELDS_FROM_SYNC = [
  'status',
  'readyToStream',
  'encodingProgress',
  'duration',
  'width',
  'height',
  'size',
  'uploadedAt',
  'readyAt',
  'lastSyncedAt',
  'requireSignedURLs',
] as const

const Player: React.FC<{ api: PluginApi; id: number | string; refreshKey: string }> = ({ id, api, refreshKey }) => {
  const [playback, setPlayback] = useState<CFStreamPlayback | null>(null)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    let cancelled = false
    api
      .playback(id)
      .then((p) => !cancelled && setPlayback(p))
      .catch((err: Error) => !cancelled && setError(err.message))
    return () => {
      cancelled = true
    }
  }, [api, id, refreshKey])

  if (error) {
    return <span style={styles.error}>Could not load the player: {error}</span>
  }
  if (!playback) {
    return <span style={styles.muted}>Loading player…</span>
  }
  if (!playback.urls) {
    return <span style={styles.muted}>This video requires signed URLs and you are not allowed to play it.</span>
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <iframe
        allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
        data-testid="cf-stream-player"
        src={playback.urls.iframe}
        style={styles.player}
        title="Cloudflare Stream player"
      />
      <details>
        <summary style={styles.muted}>Playback URLs{playback.signed ? ` (signed, expires ${new Date(playback.expiresAt!).toLocaleString()})` : ''}</summary>
        <table style={styles.table}>
          <tbody>
            {(['hls', 'dash', 'iframe', 'watch', 'thumbnail'] as const).map((key) => (
              <tr key={key}>
                <td style={{ ...styles.td, width: 90 }}>{key.toUpperCase()}</td>
                <td style={{ ...styles.td, wordBreak: 'break-all' }}>
                  <code>{playback.urls![key]}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  )
}

/**
 * The main admin UI for a Cloudflare Stream video document: upload / replace, processing status,
 * player preview, captions and downloads.
 */
export const VideoField: React.FC<{ clientProps?: VideoFieldClientProps } & Partial<VideoFieldClientProps>> = (props) => {
  const clientProps = { ...props.clientProps, ...props } as VideoFieldClientProps
  const { collectionSlug, pollIntervalMs = 3000 } = clientProps
  const { id } = useDocumentInfo()
  const { adminRoute, api } = usePluginApi(collectionSlug)
  const { dispatchFields } = useForm()
  const streamUID = useFormFields(([fields]) => fields.streamUID?.value as string | undefined)
  const formStatus = useFormFields(([fields]) => fields.status?.value as string | undefined)
  const formReady = useFormFields(([fields]) => fields.readyToStream?.value as boolean | undefined)
  const formDuration = useFormFields(([fields]) => fields.duration?.value as null | number | undefined)
  const formWidth = useFormFields(([fields]) => fields.width?.value as null | number | undefined)
  const formHeight = useFormFields(([fields]) => fields.height?.value as null | number | undefined)
  const formSize = useFormFields(([fields]) => fields.size?.value as null | number | undefined)
  const formErrorCode = useFormFields(([fields]) => fields['error.code']?.value as null | string | undefined)
  const formErrorMessage = useFormFields(([fields]) => fields['error.message']?.value as null | string | undefined)
  const formSigned = useFormFields(([fields]) => fields.requireSignedURLs?.value as boolean | undefined)
  const [synced, setSynced] = useState<null | Partial<CFStreamVideoDoc>>(null)
  const [replacing, setReplacing] = useState(false)
  const [syncError, setSyncError] = useState<null | string>(null)
  const timer = useRef<null | ReturnType<typeof setTimeout>>(null)

  const status = synced?.status ?? formStatus ?? null
  const ready = synced?.readyToStream ?? formReady ?? status === 'ready'
  const uid = synced?.streamUID ?? streamUID
  const info: Partial<CFStreamVideoDoc> = synced ?? {
    duration: formDuration,
    error: { code: formErrorCode, message: formErrorMessage },
    height: formHeight,
    requireSignedURLs: formSigned,
    size: formSize,
    width: formWidth,
  }

  const applyDoc = useCallback(
    (doc: CFStreamVideoDoc) => {
      setSynced(doc)
      for (const path of FIELDS_FROM_SYNC) {
        dispatchFields({ type: 'UPDATE', path, value: doc[path] ?? null } as never)
      }
    },
    [dispatchFields],
  )

  const sync = useCallback(async () => {
    if (!id) {
      return
    }
    try {
      const { doc } = await api.sync(id)
      applyDoc(doc)
      setSyncError(null)
    } catch (err) {
      setSyncError((err as Error).message)
    }
  }, [api, applyDoc, id])

  // Keep the latest sync in a ref so form re-renders don't tear down the polling loop.
  const syncRef = useRef(sync)
  syncRef.current = sync

  // Poll while Cloudflare is processing (works without webhooks, e.g. on localhost).
  useEffect(() => {
    if (!id || !uid || ready || status === 'error') {
      return
    }
    let cancelled = false
    const tick = async () => {
      await syncRef.current()
      if (!cancelled) {
        timer.current = setTimeout(() => void tick(), pollIntervalMs)
      }
    }
    timer.current = setTimeout(() => void tick(), 750)
    return () => {
      cancelled = true
      if (timer.current) {
        clearTimeout(timer.current)
      }
    }
  }, [id, uid, ready, status, pollIntervalMs])

  // Create view: upload first, then open the created document.
  if (!id) {
    return (
      <div data-testid="cf-stream-video-field" style={styles.card}>
        <h3 style={styles.heading}>Video</h3>
        <Uploader
          api={api}
          onComplete={(result) => {
            window.location.assign(`${adminRoute}/collections/${collectionSlug}/${result.id}`)
          }}
        />
        <span style={styles.muted}>The video document is created automatically when you upload.</span>
      </div>
    )
  }

  if (!uid || replacing) {
    return (
      <div data-testid="cf-stream-video-field" style={styles.card}>
        <div style={styles.row}>
          <h3 style={styles.heading}>{replacing ? 'Replace video' : 'Video'}</h3>
          {replacing && (
            <button onClick={() => setReplacing(false)} style={styles.button} type="button">
              Cancel
            </button>
          )}
        </div>
        <Uploader
          api={api}
          id={id}
          label={replacing ? 'Upload a replacement video' : 'Upload a video'}
          onComplete={() => {
            setReplacing(false)
            setSynced(null)
            void sync()
          }}
        />
      </div>
    )
  }

  const pct = synced?.encodingProgress ?? null
  const error = info.error
  return (
    <div data-testid="cf-stream-video-field" style={styles.card}>
      <div style={styles.row}>
        <div style={{ alignItems: 'center', display: 'flex', gap: 8 }}>
          <h3 style={styles.heading}>Video</h3>
          <span data-testid="cf-stream-status" style={styles.badge(statusTone(status))}>
            {STATUS_TEXT[status ?? ''] ?? status ?? 'Unknown'}
            {status === 'inprogress' && pct !== null ? ` ${Math.round(pct)}%` : ''}
          </span>
        </div>
        <div style={styles.actions}>
          <button data-testid="cf-stream-sync" onClick={() => void sync()} style={styles.button} type="button">
            Refresh status
          </button>
          <button onClick={() => setReplacing(true)} style={styles.button} type="button">
            Replace video
          </button>
        </div>
      </div>

      {status === 'inprogress' && pct !== null && (
        <div style={styles.progressOuter}>
          <div style={styles.progressInner(pct)} />
        </div>
      )}
      {status === 'error' && (
        <span role="alert" style={styles.error}>
          Cloudflare could not process this video{error?.code ? ` (${error.code})` : ''}
          {error?.message ? `: ${error.message}` : '.'} Try replacing it with another file.
        </span>
      )}
      {syncError && <span style={styles.error}>Status refresh failed: {syncError}</span>}
      {(status === 'pendingupload' || status === 'queued' || status === 'downloading' || status === 'inprogress') && (
        <span style={styles.muted}>Cloudflare is processing the video. This page updates automatically.</span>
      )}

      {ready && <Player api={api} id={id} refreshKey={`${uid}-${String(info.requireSignedURLs ?? '')}`} />}

      {ready && (
        <span style={styles.muted}>
          {formatDuration(info.duration)} · {info.width && info.height ? `${info.width}×${info.height} · ` : ''}
          {formatBytes(info.size)} · <code>{uid}</code>
        </span>
      )}

      {ready && <CaptionsManager api={api} id={id} />}
      {ready && <DownloadsPanel api={api} id={id} />}
    </div>
  )
}
