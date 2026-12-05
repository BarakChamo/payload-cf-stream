'use client'

import { CopyToClipboard, ShimmerEffect, useDocumentInfo, useForm, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { VideoTranslationKey } from '../translations/index.js'
import type { VideoDoc, VideoPlayback } from '../types.js'
import type { PluginApi } from './api.js'

import { CaptionsManager } from './CaptionsManager.js'
import { DownloadsPanel } from './DownloadsPanel.js'
import { formatBytes, formatDuration, statusText } from './format.js'
import { Notice, Progress, PvsButton, StatusPill, withCode } from './ui.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'
import { useT } from './useT.js'

export type VideoFieldClientProps = {
  collectionSlug: string
  defaultProvider?: string
  /** How often to poll while the provider is processing, in ms. */
  pollIntervalMs?: number
  /** The configured providers and what they support. */
  providers?: ClientProviderInfo[]
  /** Offer a watermark choice when uploading (`watermarks` option). */
  watermarks?: boolean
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
  const t = useT()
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
    return <Notice tone="danger">{t('payload-video-streaming:playerError', { error })}</Notice>
  }
  if (!playback) {
    return (
      <div aria-busy="true" className="pvs-media" style={{ background: 'none', overflow: 'hidden' }}>
        <ShimmerEffect height="100%" width="100%" />
      </div>
    )
  }
  if (!playback.urls) {
    return <Notice>{t('payload-video-streaming:playerNotAllowed')}</Notice>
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
        title={t('payload-video-streaming:playerTitle')}
      />
      <details className="pvs-disclosure">
        <summary>
          {playback.signed && playback.expiresAt
            ? t('payload-video-streaming:playbackUrlsSigned', { date: new Date(playback.expiresAt).toLocaleString() })
            : t('payload-video-streaming:playbackUrls')}
        </summary>
        <ul className="pvs-list">
          {URL_KEYS.filter(([key]) => urls[key]).map(([key, label]) => (
            <li className="pvs-list__item pvs-list__item--two" key={key}>
              <span className="pvs-muted">{label.startsWith('payload-video-streaming:') ? t(label as VideoTranslationKey) : label}</span>
              <span className="pvs-actions" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                <code style={{ minWidth: 0 }}>{urls[key]}</code>
                <CopyToClipboard successMessage={t('payload-video-streaming:copied')} value={urls[key]} />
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
  ['iframe', 'payload-video-streaming:urlPlayer'],
  ['watch', 'payload-video-streaming:urlWatch'],
  ['poster', 'payload-video-streaming:urlPoster'],
  ['thumbnail', 'payload-video-streaming:urlThumbnail'],
  ['storyboard', 'payload-video-streaming:urlStoryboard'],
] as const

/**
 * The main admin UI for a video document: upload / replace, processing status, player preview,
 * captions and downloads. Panels appear only when the document's provider supports them.
 */
export const VideoField: React.FC<{ clientProps?: VideoFieldClientProps } & Partial<VideoFieldClientProps>> = (props) => {
  const clientProps = { ...props.clientProps, ...props } as VideoFieldClientProps
  const { collectionSlug, defaultProvider, pollIntervalMs = 3000, providers = [], watermarks } = clientProps
  const { id } = useDocumentInfo()
  const { adminRoute, api } = usePluginApi(collectionSlug)
  const t = useT()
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
  const formWatermark = useFormFields(([fields]) => fields.watermark?.value as null | number | string | undefined)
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
  const providerLabel = provider?.label ?? t('payload-video-streaming:theVideoProvider')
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
      if (watermarks) {
        // A replacement may have another watermark.
        const watermark = doc.watermark
        dispatchFields({ type: 'UPDATE', path: 'watermark', value: (typeof watermark === 'object' ? watermark?.id : watermark) ?? null } as never)
      }
    },
    [dispatchFields, watermarks],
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
        <h3 className="pvs-title">{t('payload-video-streaming:videoHeading')}</h3>
        <Uploader
          api={api}
          onComplete={(result) => {
            window.location.assign(`${adminRoute}/collections/${collectionSlug}/${result.id}`)
          }}
          provider={defaultProvider}
          providers={providers}
          watermarks={watermarks}
        />
        <span className="pvs-muted">{t('payload-video-streaming:uploadCreatesDocument')}</span>
      </div>
    )
  }

  if (!(uid || pendingUpload) || replacing) {
    return (
      <div className="pvs pvs-container pvs-card" data-testid="video-video-field">
        <div className="pvs-row">
          <h3 className="pvs-title">{replacing ? t('payload-video-streaming:replaceVideo') : t('payload-video-streaming:videoHeading')}</h3>
          {replacing && <PvsButton onClick={() => setReplacing(false)}>{t('payload-video-streaming:cancel')}</PvsButton>}
        </div>
        <Uploader
          api={api}
          id={id}
          label={replacing ? t('payload-video-streaming:uploadReplacement') : t('payload-video-streaming:uploadVideoLabel')}
          onComplete={async () => {
            // Leave replace mode only once the document is re-read: the form still holds the
            // original video's fields, which would briefly show the panels for a video that's gone.
            await sync()
            setReplacing(false)
          }}
          provider={providerId}
          providers={providers}
          // A replacement keeps the video's watermark unless the editor picks another.
          watermark={(uid || pendingUpload) && formWatermark !== undefined ? formWatermark : undefined}
          watermarks={watermarks}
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
          {t('payload-video-streaming:videoHeading')}
          <StatusPill status={status} testId="video-status">
            {statusText(t, status)}
            {status === 'processing' && pct !== null ? ` ${Math.round(pct)}%` : ''}
          </StatusPill>
        </h3>
        <div className="pvs-actions">
          <PvsButton onClick={() => void sync()} testId="video-sync">
            {t('payload-video-streaming:refreshStatus')}
          </PvsButton>
          <PvsButton onClick={() => setReplacing(true)}>{t('payload-video-streaming:replaceVideo')}</PvsButton>
        </div>
      </div>

      {status === 'processing' && pct !== null && <Progress label={t('payload-video-streaming:encodingProgress')} value={pct} />}
      {status === 'error' && (
        <Notice tone="danger">
          {error?.code
            ? t('payload-video-streaming:processingFailedCode', { code: error.code, provider: providerLabel })
            : t('payload-video-streaming:processingFailed', { provider: providerLabel })}
          {error?.message ? `: ${error.message}` : '.'} {t('payload-video-streaming:processingFailedHint')}
        </Notice>
      )}
      {syncError && <Notice tone="danger">{t('payload-video-streaming:syncFailed', { error: syncError })}</Notice>}
      {busy && <Notice>{t('payload-video-streaming:processingNotice', { provider: providerLabel })}</Notice>}

      {ready && <Player api={api} id={id} refreshKey={`${uid}-${String(info.signedPlayback ?? '')}`} />}

      {ready && (
        <dl className="pvs-facts">
          <div>
            <dt>{t('payload-video-streaming:factLength')}</dt>
            <dd>{formatDuration(info.duration)}</dd>
          </div>
          {info.width && info.height ? (
            <div>
              <dt>{t('payload-video-streaming:factSize')}</dt>
              <dd>
                {info.width}×{info.height}
              </dd>
            </div>
          ) : null}
          {info.size ? (
            <div>
              <dt>{t('payload-video-streaming:factFile')}</dt>
              <dd>{formatBytes(info.size)}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t('payload-video-streaming:factId', { provider: provider?.label ?? t('payload-video-streaming:fieldProvider') })}</dt>
            <dd>
              <code>{uid}</code>
            </dd>
          </div>
        </dl>
      )}

      {caps?.signedPlayback === 'library' && (
        <Notice testId="video-library-signing">
          {withCode(
            t(info.signedPlayback ? 'payload-video-streaming:signedLibraryOn' : 'payload-video-streaming:signedLibraryOff', { provider: providerLabel }),
          )}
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
          <h4 className="pvs-subtitle">{t('payload-video-streaming:downloads')}</h4>
          <span className="pvs-muted">{t('payload-video-streaming:downloadsLibrary', { provider: providerLabel })}</span>
        </section>
      )}
    </div>
  )
}
