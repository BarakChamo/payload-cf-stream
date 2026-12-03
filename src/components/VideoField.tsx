'use client'

import { useDocumentInfo, useForm, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { VideoDoc, VideoPlayback } from '../types.js'
import type { PluginApi } from './api.js'

import { CaptionsManager } from './CaptionsManager.js'
import { DownloadsPanel } from './DownloadsPanel.js'
import { formatBytes, formatDuration, STATUS_TEXT, statusTone, styles } from './styles.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'

export type VideoFieldClientProps = {
  collectionSlug: string
  defaultProvider?: string
  /** How often to poll while the provider is processing, in ms. */
  pollIntervalMs?: number
  /** The configured providers and what they support. */
  providers?: ClientProviderInfo[]
}

const FIELDS_FROM_SYNC = [
  // Two-step providers (Mux) learn these on sync; a stale form value would overwrite them on save.
  'assetId',
  'playbackId',
  'uploadId',
  'status',
  'readyToStream',
  'progress',
  'duration',
  'width',
  'height',
  'size',
  'uploadedAt',
  'readyAt',
  'lastSyncedAt',
  'signedPlayback',
] as const

const Player: React.FC<{ api: PluginApi; id: number | string; refreshKey: string }> = ({ id, api, refreshKey }) => {
  const [playback, setPlayback] = useState<null | VideoPlayback>(null)
  const [error, setError] = useState<null | string>(null)

  useEffect(() => {
    let cancelled = false
    // A new asset (e.g. after a replacement) gets a fresh attempt: drop the previous result.
    setError(null)
    setPlayback(null)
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
        data-testid="video-player"
        src={playback.urls.iframe}
        style={styles.player}
        title="Video player"
      />
      <details>
        <summary style={styles.muted}>Playback URLs{playback.signed ? ` (signed, expires ${new Date(playback.expiresAt!).toLocaleString()})` : ''}</summary>
        <table style={styles.table}>
          <tbody>
            {(['hls', 'dash', 'iframe', 'watch', 'thumbnail'] as const)
              .filter((key) => playback.urls![key])
              .map((key) => (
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
 * The main admin UI for a video document: upload / replace, processing status, player preview,
 * captions and downloads. Panels appear only when the document's provider supports them.
 */
export const VideoField: React.FC<{ clientProps?: VideoFieldClientProps } & Partial<VideoFieldClientProps>> = (props) => {
  const clientProps = { ...props.clientProps, ...props } as VideoFieldClientProps
  const { collectionSlug, defaultProvider, pollIntervalMs = 3000, providers = [] } = clientProps
  const { id } = useDocumentInfo()
  const { adminRoute, api } = usePluginApi(collectionSlug)
  const { dispatchFields } = useForm()
  const assetId = useFormFields(([fields]) => fields.assetId?.value as string | undefined)
  const uploadId = useFormFields(([fields]) => fields.uploadId?.value as string | undefined)
  const formProvider = useFormFields(([fields]) => fields.provider?.value as string | undefined)
  const formStatus = useFormFields(([fields]) => fields.status?.value as string | undefined)
  const formReady = useFormFields(([fields]) => fields.readyToStream?.value as boolean | undefined)
  const formDuration = useFormFields(([fields]) => fields.duration?.value as null | number | undefined)
  const formWidth = useFormFields(([fields]) => fields.width?.value as null | number | undefined)
  const formHeight = useFormFields(([fields]) => fields.height?.value as null | number | undefined)
  const formSize = useFormFields(([fields]) => fields.size?.value as null | number | undefined)
  const formErrorCode = useFormFields(([fields]) => fields['error.code']?.value as null | string | undefined)
  const formErrorMessage = useFormFields(([fields]) => fields['error.message']?.value as null | string | undefined)
  const formSigned = useFormFields(([fields]) => fields.signedPlayback?.value as boolean | undefined)
  const [synced, setSynced] = useState<null | Partial<VideoDoc>>(null)
  const [replacing, setReplacing] = useState(false)
  const [syncError, setSyncError] = useState<null | string>(null)
  const timer = useRef<null | ReturnType<typeof setTimeout>>(null)

  const status = synced?.status ?? formStatus ?? null
  const ready = synced?.readyToStream ?? formReady ?? status === 'ready'
  const uid = synced?.assetId ?? assetId
  const pendingUpload = synced?.uploadId ?? uploadId
  const providerId = synced?.provider ?? formProvider ?? defaultProvider
  const provider = providers.find((p) => p.id === providerId) ?? providers[0]
  const caps = provider?.capabilities
  const providerLabel = provider?.label ?? 'The video provider'
  const info: Partial<VideoDoc> = synced ?? {
    duration: formDuration,
    error: { code: formErrorCode, message: formErrorMessage },
    height: formHeight,
    signedPlayback: formSigned,
    size: formSize,
    width: formWidth,
  }

  const applyDoc = useCallback(
    (doc: VideoDoc) => {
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

  // Poll while the provider is processing (works without webhooks, e.g. on localhost).
  useEffect(() => {
    if (!id || !(uid || pendingUpload) || ready || status === 'error') {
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
  }, [id, uid, pendingUpload, ready, status, pollIntervalMs])

  // Create view: upload first, then open the created document.
  if (!id) {
    return (
      <div data-testid="video-video-field" style={styles.card}>
        <h3 style={styles.heading}>Video</h3>
        <Uploader
          api={api}
          onComplete={(result) => {
            window.location.assign(`${adminRoute}/collections/${collectionSlug}/${result.id}`)
          }}
          provider={defaultProvider}
          providers={providers}
        />
        <span style={styles.muted}>The video document is created automatically when you upload.</span>
      </div>
    )
  }

  if (!(uid || pendingUpload) || replacing) {
    return (
      <div data-testid="video-video-field" style={styles.card}>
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
          onComplete={async () => {
            // Leave replace mode only once the document is re-read: the form still holds the
            // original video's fields, which would briefly show the panels for a video that's gone.
            await sync()
            setReplacing(false)
          }}
        />
      </div>
    )
  }

  const pct = caps?.progress ? (synced?.progress ?? null) : null
  const error = info.error
  return (
    <div data-testid="video-video-field" style={styles.card}>
      <div style={styles.row}>
        <div style={{ alignItems: 'center', display: 'flex', gap: 8 }}>
          <h3 style={styles.heading}>Video</h3>
          <span data-testid="video-status" style={styles.badge(statusTone(status))}>
            {STATUS_TEXT[status ?? ''] ?? status ?? 'Unknown'}
            {status === 'processing' && pct !== null ? ` ${Math.round(pct)}%` : ''}
          </span>
        </div>
        <div style={styles.actions}>
          <button data-testid="video-sync" onClick={() => void sync()} style={styles.button} type="button">
            Refresh status
          </button>
          <button onClick={() => setReplacing(true)} style={styles.button} type="button">
            Replace video
          </button>
        </div>
      </div>

      {status === 'processing' && pct !== null && (
        <div style={styles.progressOuter}>
          <div style={styles.progressInner(pct)} />
        </div>
      )}
      {status === 'error' && (
        <span role="alert" style={styles.error}>
          {providerLabel} could not process this video{error?.code ? ` (${error.code})` : ''}
          {error?.message ? `: ${error.message}` : '.'} Try replacing it with another file.
        </span>
      )}
      {syncError && <span style={styles.error}>Status refresh failed: {syncError}</span>}
      {(status === 'waiting' || status === 'queued' || status === 'processing') && (
        <span style={styles.muted}>{providerLabel} is processing the video. This page updates automatically.</span>
      )}

      {ready && <Player api={api} id={id} refreshKey={`${uid}-${String(info.signedPlayback ?? '')}`} />}

      {ready && (
        <span style={styles.muted}>
          {formatDuration(info.duration)} · {info.width && info.height ? `${info.width}×${info.height} · ` : ''}
          {formatBytes(info.size)} · <code>{uid}</code>
        </span>
      )}

      {caps?.signedPlayback === 'library' && (
        <span data-testid="video-library-signing" style={styles.muted}>
          Signed playback is {info.signedPlayback ? 'on' : 'off'}. It is a library-wide setting in {providerLabel} (token
          authentication), so it can't be changed for a single video.
        </span>
      )}

      {ready && caps?.captions && (
        <CaptionsManager api={api} canGenerate={caps.captions.generate} canUpload={caps.captions.upload} id={id} key={`captions-${uid}`} />
      )}
      {ready && caps?.downloads && caps.downloads.managed === 'video' && (
        <DownloadsPanel api={api} id={id} key={`downloads-${uid}`} types={caps.downloads.types} />
      )}
      {ready && caps?.downloads && caps.downloads.managed === 'library' && (
        <span style={styles.muted}>Downloads are managed in your {providerLabel} library settings.</span>
      )}
    </div>
  )
}
