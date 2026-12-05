'use client'

import React, { useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'

import { formatBytes } from './format.js'
import { Notice, Progress, PvsButton } from './ui.js'
import { useT } from './useT.js'
import { useVideoUpload } from './useVideoUpload.js'

export type UploaderProps = {
  api: PluginApi
  /** Replace the video of this document instead of creating a new one. */
  id?: number | string
  /** Heading of the drop zone. Default: "Upload a video" (translated). */
  label?: string
  onComplete: (result: CreateUploadResult) => void
  /**
   * Accept several files at once: called (with the chosen provider) when more than one file is picked
   * or dropped, e.g. to hand them to `BulkUploader`. A single file still uploads here.
   */
  onFiles?: (files: File[], provider?: string, watermark?: null | number | string) => void
  /** Configured providers. With more than one (and no `id`), editors choose where to upload. */
  providers?: ClientProviderInfo[]
  /** Preselected provider id. */
  provider?: string
  /** Preselected watermark (an id, or `null` for none). Default: the plugin's default watermark. */
  watermark?: null | number | string
  /** Offer a watermark choice (the plugin's `watermarks` option), for providers that support watermarks. */
  watermarks?: boolean
}

type WatermarkOptions = Awaited<ReturnType<PluginApi['watermarks']>>

/** The watermark choice (`''`: the default, `none`: none), once watermarks exist. */
const WatermarkSelect: React.FC<{
  api: PluginApi
  onChange: (value: null | number | string | undefined) => void
  value: null | number | string | undefined
}> = ({ api, onChange, value }) => {
  const t = useT()
  const [options, setOptions] = useState<null | WatermarkOptions>(null)
  useEffect(() => {
    api.watermarks().then(setOptions, () => setOptions(null))
  }, [api])
  if (!options?.watermarks.length) {
    return null
  }
  const fallback = options.watermarks.find((w) => w.id === options.default)
  const selected = value === undefined ? '' : value === null ? (fallback ? 'none' : '') : String(value)
  return (
    <div className="pvs-stack pvs-stack--tight">
      <label className="pvs-actions">
        <span className="pvs-muted">{t('payload-video-streaming:uploadWatermark')}</span>
        <select
          className="pvs-input"
          data-testid="video-watermark-select"
          onChange={(e) => {
            const v = e.target.value
            onChange(v === '' ? undefined : v === 'none' ? null : (options.watermarks.find((w) => String(w.id) === v)?.id ?? v))
          }}
          value={selected}
        >
          <option value="">
            {fallback ? t('payload-video-streaming:uploadWatermarkDefault', { name: fallback.name }) : t('payload-video-streaming:uploadWatermarkNone')}
          </option>
          {fallback && <option value="none">{t('payload-video-streaming:uploadWatermarkNone')}</option>}
          {options.watermarks.map((w) => (
            <option key={String(w.id)} value={String(w.id)}>
              {w.name}
            </option>
          ))}
        </select>
      </label>
      <span className="pvs-muted">{t('payload-video-streaming:uploadWatermarkHint')}</span>
    </div>
  )
}

/** Drag & drop / file picker that uploads straight to the provider with progress, pause/resume and cancel. */
export const Uploader: React.FC<UploaderProps> = ({ id, api, label, onComplete, onFiles, provider, providers = [], watermark: initialWatermark, watermarks }) => {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [chosen, setChosen] = useState(provider ?? providers[0]?.id)
  const [watermark, setWatermark] = useState(initialWatermark)
  const target = providers.find((p) => p.id === (id === undefined ? chosen : provider)) ?? (id === undefined ? undefined : providers[0])
  const offerWatermark = Boolean(watermarks && target?.capabilities.watermarks)
  const { cancel, pause, reset, resume, start, state } = useVideoUpload(api)

  const handleFiles = (files: FileList | null | undefined) => {
    const list = Array.from(files ?? [])
    if (onFiles && list.length > 1) {
      onFiles(list, id === undefined ? chosen : undefined, offerWatermark ? watermark : undefined)
      return
    }
    void handleFile(list[0])
  }

  const handleFile = async (file: File | undefined) => {
    if (!file) {
      return
    }
    if (file.type && !file.type.startsWith('video/') && !file.type.startsWith('audio/')) {
      // Providers reject non-video files after upload; warn early but still allow (some containers have no mime type).
      if (!window.confirm(t('payload-video-streaming:uploadNotVideo', { name: file.name, type: file.type }))) {
        return
      }
    }
    const result = await start(file, { id, provider: id === undefined ? chosen : undefined, ...(offerWatermark ? { watermark } : {}) })
    if (result) {
      onComplete(result)
    }
  }

  if (state.phase === 'uploading' || state.phase === 'preparing') {
    const pct = state.phase === 'uploading' && state.total ? (state.loaded / state.total) * 100 : 0
    return (
      <div className="pvs-stack" data-testid="video-upload-progress">
        <div className="pvs-row">
          <span aria-live="polite">
            {state.phase === 'preparing'
              ? t('payload-video-streaming:uploadPreparing')
              : t(state.paused ? 'payload-video-streaming:uploadPaused' : 'payload-video-streaming:uploadUploading', {
                  loaded: state.loaded > 0 ? formatBytes(state.loaded) : '0 B',
                  percent: pct.toFixed(0),
                  total: formatBytes(state.total),
                })}
          </span>
          {state.phase === 'uploading' && (
            <div className="pvs-actions">
              {state.result.upload.protocol !== 'post' &&
                (state.paused ? (
                  <PvsButton onClick={resume}>{t('payload-video-streaming:resume')}</PvsButton>
                ) : (
                  <PvsButton onClick={pause}>{t('payload-video-streaming:pause')}</PvsButton>
                ))}
              <PvsButton onClick={cancel}>{t('payload-video-streaming:cancel')}</PvsButton>
            </div>
          )}
        </div>
        <Progress label={t('payload-video-streaming:uploadProgress')} value={pct} />
      </div>
    )
  }

  return (
    <div className="pvs-stack">
      {id === undefined && providers.length > 1 && (
        <label className="pvs-actions">
          <span className="pvs-muted">{t('payload-video-streaming:uploadTo')}</span>
          <select className="pvs-input" data-testid="video-provider-select" onChange={(e) => setChosen(e.target.value)} value={chosen}>
            {providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {offerWatermark && <WatermarkSelect api={api} onChange={setWatermark} value={watermark} />}
      <div
        className={`pvs-dropzone${dragging ? ' pvs-dropzone--active' : ''}`}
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
          handleFiles(e.dataTransfer.files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            inputRef.current?.click()
          }
        }}
        role="button"
        tabIndex={0}
      >
        <strong>{label ?? t('payload-video-streaming:uploadVideoLabel')}</strong>
        <span className="pvs-muted">
          {onFiles ? t('payload-video-streaming:uploadDropHintMany') : t('payload-video-streaming:uploadDropHint')}
        </span>
        <input
          accept="video/*,audio/*,.mkv,.mov,.mp4,.webm,.avi,.flv,.mpg,.mpeg,.mxf,.ts,.lxf,.gxf,.3gp,.ogg"
          data-testid="video-file-input"
          hidden
          multiple={Boolean(onFiles)}
          onChange={(e) => {
            handleFiles(e.target.files)
            e.target.value = ''
          }}
          ref={inputRef}
          type="file"
        />
      </div>
      {state.phase === 'error' && (
        <div className="pvs-row">
          <Notice tone="danger">{state.error}</Notice>
          <PvsButton onClick={reset}>{t('payload-video-streaming:dismiss')}</PvsButton>
        </div>
      )}
    </div>
  )
}
