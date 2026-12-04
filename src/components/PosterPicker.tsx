'use client'

import { ShimmerEffect, useDocumentInfo, useField, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { VideoPlayback } from '../types.js'

import { posterCapabilities } from '../core/provider.js'
import { formatDuration } from './format.js'
import { Notice, PvsButton } from './ui.js'
import { usePluginApi } from './usePluginApi.js'

export type PosterPickerClientProps = {
  collectionSlug: string
  defaultProvider?: string
  /** Upload collection for poster images, when configured. */
  imageCollection?: string
  providers?: ClientProviderInfo[]
}

type Mode = 'animated' | 'frame' | 'image'

/** A video element playing HLS: natively where supported, otherwise with hls.js (loaded on demand). */
const ScrubVideo = React.forwardRef<HTMLVideoElement, { onTime: (seconds: number) => void; poster?: string; src: string }>(
  ({ onTime, poster, src }, forwarded) => {
    const ref = useRef<HTMLVideoElement | null>(null)
    useEffect(() => {
      const video = ref.current
      if (!video) {
        return
      }
      let destroy: (() => void) | undefined
      let cancelled = false
      const mse = typeof window !== 'undefined' && ('MediaSource' in window || 'ManagedMediaSource' in window)
      if (!mse && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src
      } else {
        void import('hls.js').then(({ default: Hls }) => {
          if (cancelled) {
            return
          }
          if (!Hls.isSupported()) {
            video.src = src
            return
          }
          const hls = new Hls({ capLevelToPlayerSize: true })
          hls.loadSource(src)
          hls.attachMedia(video)
          destroy = () => hls.destroy()
        })
      }
      return () => {
        cancelled = true
        destroy?.()
      }
    }, [src])
    return (
      <video
        controls
        data-testid="poster-video"
        muted
        onSeeked={(e) => onTime(e.currentTarget.currentTime)}
        onTimeUpdate={(e) => onTime(e.currentTarget.currentTime)}
        playsInline
        poster={poster}
        preload="metadata"
        ref={(el) => {
          ref.current = el
          if (typeof forwarded === 'function') {
            forwarded(el)
          } else if (forwarded) {
            forwarded.current = el
          }
        }}
        className="pvs-media"
      />
    )
  },
)
ScrubVideo.displayName = 'ScrubVideo'

const precise = (seconds: number) => `${formatDuration(Math.floor(seconds))}${(seconds % 1).toFixed(1).slice(1)}`

/**
 * The admin's poster picker: shows the saved poster and sets the poster fields. A frame is picked by
 * scrubbing the video (or, on providers without frame-by-time posters, from their generated
 * thumbnails); an animated clip by its start and length; an image with the upload field below.
 * Changes apply when the document is saved.
 */
export const PosterPicker: React.FC<{ clientProps?: PosterPickerClientProps } & Partial<PosterPickerClientProps>> = (props) => {
  const { collectionSlug, defaultProvider, imageCollection, providers = [] } = { ...props.clientProps, ...props } as PosterPickerClientProps
  const { id } = useDocumentInfo()
  const { api } = usePluginApi(collectionSlug)
  const providerId = useFormFields(([fields]) => fields.provider?.value as string | undefined) ?? defaultProvider
  const ready = useFormFields(([fields]) => fields.readyToStream?.value as boolean | undefined)
  const savedAt = useFormFields(([fields]) => fields.updatedAt?.value as string | undefined)
  const provider = providers.find((p) => p.id === providerId)
  const caps = provider ? posterCapabilities(provider.capabilities) : null

  const mode = useField<Mode>({ path: 'poster.mode' })
  const time = useField<null | number>({ path: 'thumbnailTime' })
  const choice = useField<null | number>({ path: 'poster.choice' })
  const clipStart = useField<null | number>({ path: 'poster.clipStart' })
  const clipDuration = useField<null | number>({ path: 'poster.clipDuration' })

  const [playback, setPlayback] = useState<null | VideoPlayback>(null)
  const [choices, setChoices] = useState<string[]>([])
  const [current, setCurrent] = useState(0)
  const [error, setError] = useState<null | string>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const stopClip = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (id === undefined || id === null || !ready) {
      return
    }
    let cancelled = false
    setError(null)
    api
      .playback(id)
      .then((p) => !cancelled && setPlayback(p))
      .catch((err: Error) => !cancelled && setError(err.message))
    if (caps?.posterFrame === 'choices') {
      api
        .posterChoices(id)
        .then(({ choices: list }) => !cancelled && setChoices(list))
        .catch(() => undefined)
    }
    return () => {
      cancelled = true
    }
  }, [api, caps?.posterFrame, id, ready, savedAt])

  const seek = useCallback((seconds: number) => {
    const video = videoRef.current
    if (video) {
      video.currentTime = seconds
    }
  }, [])

  /** Plays the clip in the preview, looping, until another action stops it. */
  const previewClip = useCallback(() => {
    const video = videoRef.current
    if (!video) {
      return
    }
    stopClip.current?.()
    const start = clipStart.value ?? 0
    const end = start + (clipDuration.value || 3)
    const loop = () => {
      if (video.currentTime >= end || video.currentTime < start - 0.5) {
        video.currentTime = start
      }
    }
    video.currentTime = start
    video.addEventListener('timeupdate', loop)
    void video.play().catch(() => undefined)
    stopClip.current = () => {
      video.removeEventListener('timeupdate', loop)
      video.pause()
    }
  }, [clipDuration.value, clipStart.value])

  useEffect(() => () => stopClip.current?.(), [])

  if (!caps || (!caps.posterFrame && !caps.animatedPoster && !imageCollection)) {
    return null
  }
  if (!ready) {
    return <p className="pvs pvs-muted">Poster options appear once the video is ready.</p>
  }

  const activeMode: Mode = mode.value ?? 'frame'
  const modes: { label: string; value: Mode }[] = [
    ...(caps.posterFrame ? [{ label: 'Frame', value: 'frame' as const }] : []),
    ...(caps.animatedPoster ? [{ label: 'Animated clip', value: 'animated' as const }] : []),
    ...(imageCollection ? [{ label: 'Image', value: 'image' as const }] : []),
  ]
  const urls = playback?.urls
  const scrubbable = Boolean(urls?.hls) && ((activeMode === 'frame' && caps.posterFrame === 'time') || (activeMode === 'animated' && caps.animatedPoster === 'clip'))

  const hint =
    activeMode === 'frame' && caps.posterFrame === 'time'
      ? `Scrub the video to a frame, then use it.${typeof time.value === 'number' ? ` Chosen: ${precise(time.value)}.` : ''}`
      : activeMode === 'frame' && caps.posterFrame === 'choices'
        ? `${provider?.label ?? 'This provider'} doesn't move posters by time. Choose one of its thumbnails:`
        : activeMode === 'animated' && caps.animatedPoster === 'clip'
          ? `A looping clip of up to 10 seconds. Scrub to where it starts.${typeof clipStart.value === 'number' ? ` Starts at ${precise(clipStart.value)}, ${clipDuration.value || 3} s long.` : ''}`
          : activeMode === 'animated' && caps.animatedPoster === 'preview'
            ? `${provider?.label ?? 'This provider'} makes its own animated preview; its range can't be chosen.`
            : 'Choose or upload the image below.'

  return (
    <div className="pvs pvs-container" data-testid="poster-picker">
      <div className="pvs-poster">
      <figure className="pvs-poster__current">
        {urls?.poster ? (
          <img alt="Current poster" className="pvs-thumb" data-testid="poster-current" decoding="async" src={urls.poster} />
        ) : error ? (
          <Notice tone="danger">{error}</Notice>
        ) : (
          <div className="pvs-thumb" style={{ overflow: 'hidden' }}>
            <ShimmerEffect height="100%" width="100%" />
          </div>
        )}
        <figcaption className="pvs-muted">Saved poster. Changes apply when you save.</figcaption>
      </figure>

      <div className="pvs-stack">
        <div aria-label="Poster type" className="pvs-tabs" role="tablist">
          {modes.map((m) => (
            <button
              aria-selected={activeMode === m.value}
              className="pvs-tab"
              data-testid={`poster-mode-${m.value}`}
              key={m.value}
              onClick={() => {
                stopClip.current?.()
                mode.setValue(m.value)
              }}
              role="tab"
              type="button"
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="pvs-muted">{hint}</span>

        {scrubbable && urls && (
          <div className="pvs-scrubber">
            <ScrubVideo onTime={setCurrent} poster={urls.thumbnail} ref={videoRef} src={urls.hls} />
            <div className="pvs-actions">
              {[-1, -0.1, 0.1, 1].map((step) => (
                <PvsButton aria-label={`${step > 0 ? 'Forward' : 'Back'} ${Math.abs(step)} seconds`} key={step} onClick={() => seek(Math.max(0, current + step))}>
                  {step > 0 ? '+' : '−'}
                  {Math.abs(step)} s
                </PvsButton>
              ))}
              <span className="pvs-time" data-testid="poster-current-time">
                {precise(current)}
              </span>
            </div>
            <div className="pvs-actions">
              {activeMode === 'frame' ? (
                <>
                  <PvsButton kind="primary" onClick={() => time.setValue(Math.round(current * 10) / 10)} testId="poster-use-frame">
                    Use this frame
                  </PvsButton>
                  {typeof time.value === 'number' && <PvsButton onClick={() => seek(time.value!)}>Show chosen frame</PvsButton>}
                </>
              ) : (
                <>
                  <PvsButton
                    kind="primary"
                    onClick={() => {
                      clipStart.setValue(Math.round(current * 10) / 10)
                      if (!clipDuration.value) {
                        clipDuration.setValue(3)
                      }
                    }}
                    testId="poster-clip-start"
                  >
                    Start clip here
                  </PvsButton>
                  <PvsButton onClick={previewClip} testId="poster-clip-preview">
                    Preview clip
                  </PvsButton>
                </>
              )}
            </div>
          </div>
        )}

        {activeMode === 'frame' && caps.posterFrame === 'choices' && (
          <div className="pvs-choices">
            {choices.map((src, i) => (
              <button
                aria-label={`Thumbnail ${i + 1}`}
                aria-pressed={choice.value === i + 1}
                className="pvs-choice"
                data-testid={`poster-choice-${i + 1}`}
                key={src}
                onClick={() => choice.setValue(i + 1)}
                type="button"
              >
                <img alt="" className="pvs-thumb" decoding="async" loading="lazy" src={src} />
              </button>
            ))}
          </div>
        )}

        {activeMode === 'animated' && caps.animatedPoster === 'preview' && urls?.animated && (
          <img alt="Animated preview" className="pvs-thumb" decoding="async" loading="lazy" src={urls.animated} style={{ maxWidth: '16rem' }} />
        )}
      </div>
      </div>
    </div>
  )
}
