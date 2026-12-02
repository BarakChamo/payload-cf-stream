'use client'

import { useConfig, useRowLabel } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { CFStreamPlayback } from '../types.js'

import { streamVideoId } from '../frontend/source.js'
import { STATUS_TEXT } from './styles.js'

type Preview = { playback?: CFStreamPlayback | null; status?: string; title?: string }

/**
 * Row label for the video block in blocks fields and Lexical: shows the selected video's thumbnail,
 * title and status so editors can tell blocks apart without expanding them.
 */
export const VideoBlockLabel: React.FC<{ clientProps?: { collectionSlug?: string }; collectionSlug?: string }> = (props) => {
  const collectionSlug = props.collectionSlug ?? props.clientProps?.collectionSlug ?? 'cf-stream-videos'
  const { data, rowNumber } = useRowLabel<{ caption?: string; video?: unknown }>()
  const { config } = useConfig()
  const apiBase = `${(config as { serverURL?: string }).serverURL ?? ''}${config.routes?.api ?? '/api'}`
  const id = streamVideoId(data?.video)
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
  const title = data?.caption || preview?.title || (id === null ? 'No video selected' : 'Video')
  const number = typeof rowNumber === 'number' ? String(rowNumber + 1).padStart(2, '0') : ''

  return (
    <span data-cf-stream-block-label="" style={{ alignItems: 'center', display: 'inline-flex', gap: 8, minWidth: 0 }}>
      {thumb ? (
        <img alt="" height={27} src={`${thumb}${thumb.includes('?') ? '&' : '?'}height=54`} style={{ borderRadius: 2, objectFit: 'cover' }} width={48} />
      ) : null}
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {number ? `${number} ` : ''}
        {title}
      </span>
      {preview?.status && preview.status !== 'ready' ? (
        <span style={{ fontSize: 12, opacity: 0.7 }}>({STATUS_TEXT[preview.status] ?? preview.status})</span>
      ) : null}
    </span>
  )
}
