'use client'

import React from 'react'

import type { VideoPlayback } from '../types.js'

import { sizedThumbnail, StatusPill } from './ui.js'

/** List-view cell: the video's still thumbnail (from the virtual `playback` field), or its status. */
export const ThumbnailCell: React.FC<{ rowData?: Record<string, unknown> }> = ({ rowData }) => {
  const playback = rowData?.playback as null | undefined | VideoPlayback
  const status = rowData?.status as string | undefined
  const thumb = playback?.readyToStream ? playback.urls?.thumbnail : undefined
  if (thumb) {
    return (
      <span className="pvs" style={{ display: 'inline-block' }}>
        <img
          alt=""
          className="pvs-thumb pvs-cell-thumb"
          decoding="async"
          height={45}
          loading="lazy"
          src={sizedThumbnail(thumb, playback?.provider, 90)}
          width={80}
        />
      </span>
    )
  }
  return (
    <span className="pvs">
      <StatusPill status={status} />
    </span>
  )
}
