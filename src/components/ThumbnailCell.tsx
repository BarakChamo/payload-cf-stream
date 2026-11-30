'use client'

import React from 'react'

import type { CFStreamPlayback } from '../types.js'

import { STATUS_TEXT, statusTone, styles } from './styles.js'

/** List-view cell: poster thumbnail (from the virtual `playback` field) or the processing status. */
export const ThumbnailCell: React.FC<{ rowData?: Record<string, unknown> }> = ({ rowData }) => {
  const playback = rowData?.playback as CFStreamPlayback | null | undefined
  const status = rowData?.status as string | undefined
  const thumb = playback?.readyToStream ? playback.urls?.thumbnail : undefined
  if (thumb) {
    const src = `${thumb}${thumb.includes('?') ? '&' : '?'}height=80`
    return <img alt="" height={45} src={src} style={{ borderRadius: 3, objectFit: 'cover' }} width={80} />
  }
  return <span style={styles.badge(statusTone(status))}>{STATUS_TEXT[status ?? ''] ?? '—'}</span>
}
