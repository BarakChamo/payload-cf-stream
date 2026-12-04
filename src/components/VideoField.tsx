'use client'

import { CopyToClipboard, ShimmerEffect, useDocumentInfo, useForm, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { VideoDoc, VideoPlayback } from '../types.js'
import type { PluginApi } from './api.js'

import { CaptionsManager } from './CaptionsManager.js'
import { DownloadsPanel } from './DownloadsPanel.js'
import { formatBytes, formatDuration, STATUS_TEXT } from './format.js'
import { Notice, Progress, PvsButton, StatusPill } from './ui.js'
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
    return <Notice tone="danger">Could not load the player: {error}</Notice>
  }
  if (!playback) {
    return (
      <div aria-busy="true" className="pvs-media" style={{ background: 'none', overflow: 'hidden' }}>
        <ShimmerEffect height="100%" width="100%" />
      </div>
    )
  }
  if (!playback.urls) {
    return <Notice>This video requires signed URLs and you are not allowed to play it.</Notice>
  }
  const urls = playback.urls
  return (
    <div className="pvs-stack">
      <iframe
        allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture"
        allowFullScreen
        className="pvs-media"
        data-testid="video-player"
        loading="lazy"
        src={urls.iframe}
        title="Video player"
      />
      <details className="pvs-disclosure">
        <summary>
          Playback URLs{playback.signed && playback.expiresAt ? ` (signed, expires ${new Date(playback.expiresAt).toLocaleString()})` : ''}
        </summary>
        <ul className="pvs-list">
          {URL_KEYS.filter(([key]) => urls[key]).map(([key, label]) => (
            <li className="pvs-list__item pvs-list__item--two" key={key}>
              <span className="pvs-muted">{label}</span>
              <span className="pvs-actions" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                <code style={{ minWidth: 0 }}>{urls[key]}</code>
                <CopyToClipboard successMessage="Copied" value={urls[key]} />
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

const URL_KEYS = [
  ['hls', 'HLS'],
  ['dash', 'DASH'],
  ['iframe', 'Player'],
  ['watch', 'Watch page'],
  ['poster', 'Poster'],
  ['thumbnail', 'Thumbnail'],
  ['storyboard', 'Storyboard'],
] as const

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
      <div className="pvs pvs-container pvs-card" data-testid="video-video-field">
        <h3 className="pvs-title">Video</h3>
        <Uploader
          api={api}
          onComplete={(result) => {
            window.location.assign(`${adminRoute}/collections/${collectionSlug}/${result.id}`)
          }}
          provider={defaultProvider}
          providers={providers}
        />
        <span className="pvs-muted">The video document is created automatically when you upload.</span>
      </div>
    )
  }

  if (!(uid || pendingUpload) || replacing) {
    return (
      <div className="pvs pvs-container pvs-card" data-testid="video-video-field">
        <div className="pvs-row">
          <h3 className="pvs-title">{replacing ? 'Replace video' : 'Video'}</h3>
          {replacing && <PvsButton onClick={() => setReplacing(false)}>Cancel</PvsButton>}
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
  const busy = status === 'waiting' || status === 'queued' || status === 'processing'
  return (
    <div className="pvs pvs-container pvs-card" data-testid="video-video-field">
      <div className="pvs-row">
        <h3 className="pvs-title">
          Video
          <StatusPill status={status} testId="video-status">
            {STATUS_TEXT[status ?? ''] ?? status ?? 'Unknown'}
            {status === 'processing' && pct !== null ? ` ${Math.round(pct)}%` : ''}
          </StatusPill>
        </h3>
        <div className="pvs-actions">
          <PvsButton onClick={() => void sync()} testId="video-sync">
            Refresh status
          </PvsButton>
          <PvsButton onClick={() => setReplacing(true)}>Replace video</PvsButton>
        </div>
      </div>

      {status === 'processing' && pct !== null && <Progress label="Encoding progress" value={pct} />}
      {status === 'error' && (
        <Notice tone="danger">
          {providerLabel} could not process this video{error?.code ? ` (${error.code})` : ''}
          {error?.message ? `: ${error.message}` : '.'} Try replacing it with another file.
        </Notice>
      )}
      {syncError && <Notice tone="danger">Status refresh failed: {syncError}</Notice>}
      {busy && <Notice>{providerLabel} is processing the video. This page updates automatically.</Notice>}

      {ready && <Player api={api} id={id} refreshKey={`${uid}-${String(info.signedPlayback ?? '')}`} />}

      {ready && (
        <dl className="pvs-facts">
          <div>
            <dt>Length</dt>
            <dd>{formatDuration(info.duration)}</dd>
          </div>
          {info.width && info.height ? (
            <div>
              <dt>Size</dt>
              <dd>
                {info.width}×{info.height}
              </dd>
            </div>
          ) : null}
          {info.size ? (
            <div>
              <dt>File</dt>
              <dd>{formatBytes(info.size)}</dd>
            </div>
          ) : null}
          <div>
            <dt>{provider?.label ?? 'Provider'} ID</dt>
            <dd>
              <code>{uid}</code>
            </dd>
          </div>
        </dl>
      )}

      {caps?.signedPlayback === 'library' && (
        <Notice testId="video-library-signing">
          Signed playback is {info.signedPlayback ? 'on' : 'off'} for every {providerLabel} video. It&apos;s set in the provider&apos;s configuration
          (<code>signedPlayback</code>), so it can&apos;t be changed for a single video.
        </Notice>
      )}

      {ready && caps?.captions && (
        <CaptionsManager api={api} canGenerate={caps.captions.generate} canUpload={caps.captions.upload} id={id} key={`captions-${uid}`} />
      )}
      {ready && caps?.downloads && caps.downloads.managed === 'video' && (
        <DownloadsPanel api={api} id={id} key={`downloads-${uid}`} types={caps.downloads.types} />
      )}
      {ready && caps?.downloads && caps.downloads.managed === 'library' && (
        <section className="pvs-section">
          <h4 className="pvs-subtitle">Downloads</h4>
          <span className="pvs-muted">Downloads are managed in your {providerLabel} library settings.</span>
        </section>
      )}
    </div>
  )
}
