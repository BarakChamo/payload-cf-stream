'use client'

import { useDocumentInfo, useFormFields } from '@payloadcms/ui'
import React, { useCallback, useRef, useState } from 'react'

import type { AudioTrack, ClientProviderInfo, ProviderCapabilities } from '../core/provider.js'
import type { VideoTranslationKey } from '../translations/index.js'
import type { PluginApi } from './api.js'

import { LANGUAGE_RE, stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { usePluginApi } from './usePluginApi.js'
import { useT } from './useT.js'
import { useTrackList } from './useTrackList.js'

type Caps = Exclude<ProviderCapabilities['audioTracks'], false | undefined>
type Result = Promise<{ audioTracks: AudioTrack[] }>
const EMPTY = { label: '', language: '', url: '' }

/** Lists, adds (from a URL or an uploaded file), renames, sets the default of and deletes extra audio tracks. */
export const AudioTracksPanel: React.FC<{
  api: PluginApi
  caps: Caps
  id: number | string
  providerLabel: string
  /** An upload collection editors can upload audio files to (`audioTracks.sourceCollection`). */
  sourceCollection?: string
}> = ({ id, api, caps, providerLabel, sourceCollection }) => {
  const t = useT()
  const [form, setForm] = useState(EMPTY)
  const [renaming, setRenaming] = useState<null | { id: string; label: string }>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const { busy, error, items: tracks, run: runList } = useTrackList<AudioTrack>(
    useCallback(async () => (await api.audioTracks(id)).audioTracks, [api, id]),
  )
  const run = (fn: () => Result, after?: () => void) => void runList(async () => (await fn()).audioTracks, after)
  const button = (key: VideoTranslationKey, onClick: () => void, disabled = busy, testId?: string) => (
    <PvsButton disabled={disabled} key={key} onClick={onClick} testId={testId}>
      {t(key)}
    </PvsButton>
  )
  const input = (name: keyof typeof EMPTY, placeholder: string, style?: React.CSSProperties) => (
    <input
      aria-label={placeholder}
      className="pvs-input"
      data-testid={`video-audio-${name}`}
      onChange={(e) => setForm({ ...form, [name]: name === 'label' ? e.target.value : e.target.value.trim() })}
      placeholder={placeholder}
      style={style}
      value={form[name]}
    />
  )

  const label = form.label.trim()
  const languageOk = form.language ? LANGUAGE_RE.test(form.language) : !caps.language
  const canAdd = !busy && Boolean(label) && languageOk
  const add = (source: () => Promise<{ source?: number | string; url?: string }>) =>
    run(async () => api.addAudioTrack(id, { label, language: form.language || undefined, ...(await source()) }), () => setForm(EMPTY))

  const rowActions = (track: AudioTrack) =>
    renaming?.id === track.id
      ? [
          button('payload-video-streaming:audioSave', () => run(() => api.updateAudioTrack(id, track.id, { label: renaming.label }), () => setRenaming(null)), busy || !renaming.label.trim()),
          button('payload-video-streaming:cancel', () => setRenaming(null), false),
        ]
      : [
          caps.rename && button('payload-video-streaming:audioRename', () => setRenaming({ id: track.id, label: track.label })),
          caps.setDefault && !track.default && track.status === 'ready' && button('payload-video-streaming:audioMakeDefault', () => run(() => api.updateAudioTrack(id, track.id, { default: true }))),
          // A default track can't be deleted until another one becomes the default.
          !track.default && button('payload-video-streaming:delete', () => run(() => api.deleteAudioTrack(id, track.id))),
        ]

  return (
    <section className="pvs-section" data-testid="video-audio-tracks">
      <h4 className="pvs-subtitle">{t('payload-video-streaming:audioTracks')}</h4>
      {!tracks || tracks.length === 0 ? (
        <span className="pvs-muted">{t(tracks ? 'payload-video-streaming:audioEmpty' : 'payload-video-streaming:loading')}</span>
      ) : (
        <ul className="pvs-list">
          {tracks.map((track) => (
            <li className="pvs-list__item" data-track={track.label} key={track.id}>
              {renaming?.id === track.id ? (
                <input aria-label={t('payload-video-streaming:audioLabel')} className="pvs-input" onChange={(e) => setRenaming({ ...renaming, label: e.target.value })} value={renaming.label} />
              ) : (
                <span style={{ minWidth: 0 }}>
                  {track.label} {track.language && <code>{track.language}</code>}
                </span>
              )}
              <span className="pvs-actions">
                <StatusPill status={track.status === 'processing' ? 'queued' : track.status}>{stateText(t, track.status)}</StatusPill>
                {track.default && <StatusPill tone="success">{t('payload-video-streaming:audioDefault')}</StatusPill>}
              </span>
              <span className="pvs-actions pvs-actions--end">{rowActions(track)}</span>
            </li>
          ))}
        </ul>
      )}
      {tracks?.some((track) => track.default) && <span className="pvs-muted">{t('payload-video-streaming:audioDefaultNote', { provider: providerLabel })}</span>}
      <div className="pvs-actions">
        {input('label', t('payload-video-streaming:audioLabel'))}
        {input('language', t('payload-video-streaming:audioLanguage'), { width: '9rem' })}
        {input('url', t('payload-video-streaming:audioUrl'), { flex: '1 1 16rem' })}
        {button('payload-video-streaming:audioAdd', () => add(async () => ({ url: form.url })), !canAdd || !/^https?:\/\/\S+$/.test(form.url), 'video-audio-add')}
        {sourceCollection && button('payload-video-streaming:audioUpload', () => fileRef.current?.click(), !canAdd, 'video-audio-upload')}
      </div>
      {sourceCollection && (
        <input
          accept="audio/*"
          data-testid="video-audio-file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              add(async () => ({ source: await api.uploadToCollection(sourceCollection, file) }))
            }
          }}
          ref={fileRef}
          type="file"
        />
      )}
      <span className="pvs-muted">{t('payload-video-streaming:audioHint', { provider: providerLabel })}</span>
      {form.language && !languageOk && <Notice tone="warning">{t('payload-video-streaming:captionLanguageInvalid')}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
    </section>
  )
}

export type AudioTracksFieldClientProps = {
  collectionSlug: string
  defaultProvider?: string
  providers?: ClientProviderInfo[]
  sourceCollection?: string
}

/** The "Audio tracks" field of the videos collection: the panel for the document being edited, once its video is ready. */
export const AudioTracksField: React.FC<{ clientProps?: AudioTracksFieldClientProps } & Partial<AudioTracksFieldClientProps>> = (props) => {
  const { collectionSlug, defaultProvider, providers = [], sourceCollection } = { ...props.clientProps, ...props } as AudioTracksFieldClientProps
  const { id } = useDocumentInfo()
  const { api } = usePluginApi(collectionSlug)
  const field = useFormFields(([fields]) => fields)
  const provider = providers.find((p) => p.id === ((field.provider?.value as string | undefined) ?? defaultProvider))
  const caps = provider?.capabilities.audioTracks
  if (id === undefined || id === null || !field.readyToStream?.value || !caps || !provider) {
    return null
  }
  return (
    <div className="pvs pvs-container">
      <AudioTracksPanel api={api} caps={caps} id={id} key={`${String(id)}-${String(field.assetId?.value ?? '')}`} providerLabel={provider.label} sourceCollection={sourceCollection} />
    </div>
  )
}
