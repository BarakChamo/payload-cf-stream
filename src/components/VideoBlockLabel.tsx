'use client'

import { useConfig, useRowLabel } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { VideoPlayback } from '../types.js'

import { videoDocId } from '../frontend/source.js'
import { sizedThumbnail, StatusPill } from './ui.js'
import { useT } from './useT.js'

type Preview = { playback?: VideoPlayback | null; status?: string; title?: string }

/**
 * Row label for the video block in blocks fields and Lexical: shows the selected video's thumbnail,
 * title and status so editors can tell blocks apart without expanding them.
 */
export const VideoBlockLabel: React.FC<{ clientProps?: { collectionSlug?: string }; collectionSlug?: string }> = (props) => {
  const collectionSlug = props.collectionSlug ?? props.clientProps?.collectionSlug ?? 'videos'
  const { data, rowNumber } = useRowLabel<{ caption?: string; video?: unknown }>()
  const { config } = useConfig()
  const t = useT()
  const apiBase = `${(config as { serverURL?: string }).serverURL ?? ''}${config.routes?.api ?? '/api'}`
  const id = videoDocId(data?.video)
  const [preview, setPreview] = useState<null | Preview>(null)

  useEffect(() => {
    if (id === null) {
      setPreview(null)
      return
    }
    if (typeof data?.video === 'object' && data.video !== null && 'title' in data.video) {
      setPreview(data.video as Preview)
      return
    }
    const controller = new AbortController()
    fetch(`${apiBase}/${collectionSlug}/${encodeURIComponent(String(id))}?depth=0`, {
      credentials: 'include',
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<Preview>) : null))
      .then(setPreview)
      .catch(() => undefined)
    return () => controller.abort()
  }, [apiBase, collectionSlug, data?.video, id])

  const thumb = preview?.playback?.readyToStream ? preview.playback.urls?.thumbnail : undefined
  const title = data?.caption || preview?.title || (id === null ? t('payload-video-streaming:blockNoVideo') : t('payload-video-streaming:blockVideo'))
  const number = typeof rowNumber === 'number' ? String(rowNumber + 1).padStart(2, '0') : ''

  return (
    <span className="pvs pvs-block-label" data-video-block-label="">
      {thumb ? (
        <img
          alt=""
          className="pvs-thumb pvs-block-label__thumb"
          decoding="async"
          height={27}
          loading="lazy"
          src={sizedThumbnail(thumb, preview?.playback?.provider, 54)}
          width={48}
        />
      ) : null}
      <span className="pvs-block-label__title">
        {number ? `${number} ` : ''}
        {title}
      </span>
      {preview?.status && preview.status !== 'ready' ? <StatusPill status={preview.status} /> : null}
    </span>
  )
}
