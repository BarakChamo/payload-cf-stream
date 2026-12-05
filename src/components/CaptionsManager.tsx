'use client'

import React, { useCallback, useRef, useState } from 'react'

import type { PluginApi } from './api.js'

import { LANGUAGE_RE, stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { useTrackList } from './useTrackList.js'
import { useT } from './useT.js'

type Caption = { generated?: boolean | null; label?: null | string; language: string; status?: null | string }

/** Lists, uploads (.vtt), AI-generates and deletes caption tracks (as far as the provider supports). */
export const CaptionsManager: React.FC<{ api: PluginApi; canGenerate?: boolean; canUpload?: boolean; id: number | string }> = ({
  id,
  api,
  canGenerate = true,
  canUpload = true,
}) => {
  const t = useT()
  const [language, setLanguage] = useState('en')
  const fileRef = useRef<HTMLInputElement>(null)
  const { busy, error, items: captions, run: runList } = useTrackList<Caption>(
    useCallback(async () => (await api.captions(id)).captions, [api, id]),
  )
  const run = (fn: () => Promise<{ captions: unknown[] }>) => runList(async () => (await fn()).captions as Caption[])

  const validLanguage = LANGUAGE_RE.test(language)

  return (
    <section className="pvs-section" data-testid="video-captions">
      <h4 className="pvs-subtitle">{t('payload-video-streaming:captions')}</h4>
      {captions === null ? (
        <span className="pvs-muted">{t('payload-video-streaming:loading')}</span>
      ) : captions.length === 0 ? (
        <span className="pvs-muted">{t('payload-video-streaming:captionsEmpty')}</span>
      ) : (
        <ul className="pvs-list">
          {captions.map((c) => (
            <li className="pvs-list__item" key={c.language}>
              <span style={{ minWidth: 0 }}>
                <code>{c.language}</code> {c.label && c.label !== c.language ? c.label : ''}
                {c.generated ? ` ${t('payload-video-streaming:captionGenerated')}` : ''}
              </span>
              <span>
                <StatusPill status={c.status === 'processing' ? 'queued' : (c.status ?? 'ready')}>{stateText(t, c.status ?? 'ready')}</StatusPill>
              </span>
              <span className="pvs-actions pvs-actions--end">
                <PvsButton disabled={busy} onClick={() => void run(() => api.deleteCaption(id, c.language))}>
                  {t('payload-video-streaming:delete')}
                </PvsButton>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="pvs-actions">
        <input
          aria-label={t('payload-video-streaming:captionLanguage')}
          className="pvs-input"
          data-testid="video-caption-language"
          onChange={(e) => setLanguage(e.target.value.trim())}
          placeholder="en"
          style={{ width: '6rem' }}
          value={language}
        />
        {canUpload && (
          <PvsButton disabled={busy || !validLanguage} onClick={() => fileRef.current?.click()} testId="video-caption-upload">
            {t('payload-video-streaming:captionsUpload')}
          </PvsButton>
        )}
        {canGenerate && (
          <PvsButton disabled={busy || !validLanguage} onClick={() => void run(() => api.generateCaption(id, language))}>
            {t('payload-video-streaming:captionsGenerate')}
          </PvsButton>
        )}
        <input
          accept=".vtt,text/vtt"
          data-testid="video-caption-file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) {
              void run(() => api.uploadCaption(id, language, file))
            }
          }}
          ref={fileRef}
          type="file"
        />
      </div>
      {!validLanguage && <Notice tone="warning">{t('payload-video-streaming:captionLanguageInvalid')}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
    </section>
  )
}
