'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { PluginApi } from './api.js'

import { statusTone, styles } from './styles.js'

type DownloadState = { percentComplete?: number; status: string; url?: string }
type Downloads = { audio?: DownloadState; default?: DownloadState }

const LABELS = { audio: 'Audio (M4A)', default: 'Video (MP4)' } as const

/** Enables / removes MP4 and audio-only downloads and shows their progress. */
export const DownloadsPanel: React.FC<{ api: PluginApi; id: number | string }> = ({ id, api }) => {
  const [downloads, setDownloads] = useState<Downloads | null>(null)
  const [busy, setBusy] = useState(false)
  // Separate so a background refresh can't hide the error of an action the user just took.
  const [loadError, setLoadError] = useState<null | string>(null)
  const [actionError, setActionError] = useState<null | string>(null)
  const error = actionError ?? loadError

  const load = useCallback(async () => {
    try {
      const { downloads: d } = await api.downloads(id)
      setDownloads(d)
      setLoadError(null)
    } catch (err) {
      setLoadError((err as Error).message)
    }
  }, [api, id])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!downloads || !Object.values(downloads).some((d) => d?.status === 'inprogress')) {
      return
    }
    const t = setTimeout(() => void load(), 3000)
    return () => clearTimeout(t)
  }, [downloads, load])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setActionError(null)
    try {
      await fn()
      await load()
    } catch (err) {
      setActionError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-testid="cf-stream-downloads" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <h4 style={styles.heading}>Downloads</h4>
      {downloads === null ? (
        <span style={styles.muted}>Loading…</span>
      ) : (
        <table style={styles.table}>
          <tbody>
            {(['default', 'audio'] as const).map((type) => {
              const d = downloads[type]
              return (
                <tr key={type}>
                  <td style={styles.td}>{LABELS[type]}</td>
                  <td style={styles.td}>
                    {d ? (
                      <span data-testid={`cf-stream-download-${type}`} style={styles.badge(statusTone(d.status === 'inprogress' ? 'queued' : d.status))}>
                        {d.status}
                        {d.status === 'inprogress' && typeof d.percentComplete === 'number' ? ` ${Math.round(d.percentComplete)}%` : ''}
                      </span>
                    ) : (
                      <span style={styles.muted}>Off</span>
                    )}
                  </td>
                  <td style={{ ...styles.td, textAlign: 'right' }}>
                    {d?.status === 'ready' && d.url && (
                      <a href={d.url} rel="noreferrer" style={{ marginRight: 8 }} target="_blank">
                        Open
                      </a>
                    )}
                    {d ? (
                      <button disabled={busy} onClick={() => void run(() => api.deleteDownload(id, type))} style={styles.button} type="button">
                        Remove
                      </button>
                    ) : (
                      <button
                        data-testid={`cf-stream-enable-${type}`}
                        disabled={busy}
                        onClick={() => void run(() => api.createDownload(id, type))}
                        style={styles.button}
                        type="button"
                      >
                        Enable
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {error && (
        <span role="alert" style={styles.error}>
          {error}
        </span>
      )}
      <span style={styles.muted}>Signed videos need a token with downloads allowed; use the playback endpoint.</span>
    </div>
  )
}
