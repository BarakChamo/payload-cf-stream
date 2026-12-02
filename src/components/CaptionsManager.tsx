'use client'

import React, { useCallback, useEffect, useRef, useState } from 'react'

import type { PluginApi } from './api.js'

import { statusTone, styles } from './styles.js'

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
    <div data-testid="video-captions" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h4 style={styles.heading}>Captions</h4>
      {captions === null ? (
        <span style={styles.muted}>Loading…</span>
      ) : captions.length === 0 ? (
        <span style={styles.muted}>No captions yet.</span>
      ) : (
        <table style={styles.table}>
          <tbody>
            {captions.map((c) => (
              <tr key={c.language}>
                <td style={styles.td}>
                  <code>{c.language}</code> {c.label && c.label !== c.language ? c.label : ''}
                  {c.generated ? ' (AI)' : ''}
                </td>
                <td style={styles.td}>
                  <span style={styles.badge(statusTone(c.status === 'processing' ? 'queued' : c.status))}>{c.status ?? 'ready'}</span>
                </td>
                <td style={{ ...styles.td, textAlign: 'right' }}>
                  <button
                    disabled={busy}
                    onClick={() => void run(() => api.deleteCaption(id, c.language))}
                    style={styles.button}
                    type="button"
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div style={styles.actions}>
        <input
          aria-label="Caption language (BCP 47)"
          data-testid="video-caption-language"
          onChange={(e) => setLanguage(e.target.value.trim())}
          placeholder="en"
          style={{ ...styles.input, width: 90 }}
          value={language}
        />
        {canUpload && (
          <button
            data-testid="video-caption-upload"
            disabled={busy || !validLanguage}
            onClick={() => fileRef.current?.click()}
            style={styles.button}
            type="button"
          >
            Upload .vtt
          </button>
        )}
        {canGenerate && (
          <button
            disabled={busy || !validLanguage}
            onClick={() => void run(() => api.generateCaption(id, language))}
            style={styles.button}
            type="button"
          >
            Generate with AI
          </button>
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
      {!validLanguage && <span style={styles.error}>Use a language tag like “en” or “pt-BR”.</span>}
      {error && (
        <span role="alert" style={styles.error}>
          {error}
        </span>
      )}
    </div>
  )
}
