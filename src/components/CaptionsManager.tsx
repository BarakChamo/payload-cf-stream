'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { PluginApi } from './api.js'

import { Notice, PvsButton, StatusPill } from './ui.js'

type Caption = { generated?: boolean | null; label?: null | string; language: string; status?: null | string }

const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/** Lists, uploads (.vtt), AI-generates and deletes caption tracks (as far as the provider supports). */
export const CaptionsManager: React.FC<{ api: PluginApi; canGenerate?: boolean; canUpload?: boolean; id: number | string }> = ({
  id,
  api,
  canGenerate = true,
  canUpload = true,
}) => {
  const [captions, setCaptions] = useState<Caption[] | null>(null)
  const [language, setLanguage] = useState('en')
  const [busy, setBusy] = useState(false)
  // Separate so a background refresh can't hide the error of an action the user just took.
  const [loadError, setLoadError] = useState<null | string>(null)
  const [actionError, setActionError] = useState<null | string>(null)
  const error = actionError ?? loadError
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const { captions: list } = await api.captions(id)
      setCaptions(list)
      setLoadError(null)
      return list
    } catch (err) {
      setLoadError((err as Error).message)
      return []
    }
  }, [api, id])

  useEffect(() => {
    void load()
  }, [load])

  // Poll while auto-generated captions are in progress.
  useEffect(() => {
    if (!captions?.some((c) => c.status === 'processing')) {
      return
    }
    const t = setTimeout(() => void load(), 3000)
    return () => clearTimeout(t)
  }, [captions, load])

  const run = async (fn: () => Promise<{ captions: unknown[] }>) => {
    setBusy(true)
    setActionError(null)
    try {
      const result = await fn()
      setCaptions(result.captions as Caption[])
    } catch (err) {
      setActionError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const validLanguage = LANGUAGE_RE.test(language)

  return (
    <section className="pvs-section" data-testid="video-captions">
      <h4 className="pvs-subtitle">Captions</h4>
      {captions === null ? (
        <span className="pvs-muted">Loading…</span>
      ) : captions.length === 0 ? (
        <span className="pvs-muted">No captions yet.</span>
      ) : (
        <ul className="pvs-list">
          {captions.map((c) => (
            <li className="pvs-list__item" key={c.language}>
              <span style={{ minWidth: 0 }}>
                <code>{c.language}</code> {c.label && c.label !== c.language ? c.label : ''}
                {c.generated ? ' (AI)' : ''}
              </span>
              <span>
                <StatusPill status={c.status === 'processing' ? 'queued' : (c.status ?? 'ready')}>{c.status ?? 'ready'}</StatusPill>
              </span>
              <span className="pvs-actions pvs-actions--end">
                <PvsButton disabled={busy} onClick={() => void run(() => api.deleteCaption(id, c.language))}>
                  Delete
                </PvsButton>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="pvs-actions">
        <input
          aria-label="Caption language (BCP 47)"
          className="pvs-input"
          data-testid="video-caption-language"
          onChange={(e) => setLanguage(e.target.value.trim())}
          placeholder="en"
          style={{ width: '6rem' }}
          value={language}
        />
        {canUpload && (
          <PvsButton disabled={busy || !validLanguage} onClick={() => fileRef.current?.click()} testId="video-caption-upload">
            Upload .vtt
          </PvsButton>
        )}
        {canGenerate && (
          <PvsButton disabled={busy || !validLanguage} onClick={() => void run(() => api.generateCaption(id, language))}>
            Generate with AI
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
      {!validLanguage && <Notice tone="warning">Use a language tag like “en” or “pt-BR”.</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
    </section>
  )
}
