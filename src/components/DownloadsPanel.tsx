'use client'

import React, { useCallback, useEffect, useState } from 'react'

import type { Downloads, DownloadType } from '../core/provider.js'
import type { PluginApi } from './api.js'

import { stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'

const LABELS = { audio: 'payload-video-streaming:downloadAudio', default: 'payload-video-streaming:downloadVideo' } as const

/** Enables / removes MP4 and audio-only downloads and shows their progress. */
export const DownloadsPanel: React.FC<{ api: PluginApi; id: number | string; types?: readonly DownloadType[] }> = ({
  id,
  api,
  types = ['default', 'audio'],
}) => {
  const t = useT()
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
    if (!downloads || !Object.values(downloads).some((d) => d?.status === 'processing')) {
      return
    }
    const timer = setTimeout(() => void load(), 3000)
    return () => clearTimeout(timer)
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
    <section className="pvs-section" data-testid="video-downloads">
      <h4 className="pvs-subtitle">{t('payload-video-streaming:downloads')}</h4>
      {downloads === null ? (
        <span className="pvs-muted">{t('payload-video-streaming:loading')}</span>
      ) : (
        <ul className="pvs-list">
          {types.map((type) => {
            const d = downloads[type]
            return (
              <li className="pvs-list__item" key={type}>
                <span>{t(LABELS[type])}</span>
                <span>
                  {d ? (
                    <StatusPill status={d.status === 'processing' ? 'queued' : d.status} testId={`video-download-${type}`}>
                      {stateText(t, d.status)}
                      {d.status === 'processing' && typeof d.percent === 'number' ? ` ${Math.round(d.percent)}%` : ''}
                    </StatusPill>
                  ) : (
                    <span className="pvs-muted">{t('payload-video-streaming:downloadOff')}</span>
                  )}
                </span>
                <span className="pvs-actions pvs-actions--end">
                  {d?.status === 'ready' && d.url && (
                    <a href={d.url} rel="noreferrer" target="_blank">
                      {t('payload-video-streaming:downloadOpen')}
                    </a>
                  )}
                  {d ? (
                    <PvsButton disabled={busy} onClick={() => void run(() => api.deleteDownload(id, type))}>
                      {t('payload-video-streaming:downloadRemove')}
                    </PvsButton>
                  ) : (
                    <PvsButton disabled={busy} onClick={() => void run(() => api.createDownload(id, type))} testId={`video-enable-${type}`}>
                      {t('payload-video-streaming:downloadEnable')}
                    </PvsButton>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      <span className="pvs-muted">{t('payload-video-streaming:downloadsSignedHint')}</span>
    </section>
  )
}
