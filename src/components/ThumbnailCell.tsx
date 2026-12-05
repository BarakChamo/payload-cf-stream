'use client'

import React from 'react'

import { isRecord, stringOrUndefined } from './guards.js'
import { sizedThumbnail, StatusPill } from './ui.js'

/** @description The still thumbnail of a list row's virtual `playback` field, once it can stream. */
const rowThumbnail = (
	playback: unknown,
): { provider: string | undefined; thumb: string } | undefined => {
	if (!isRecord(playback) || playback.readyToStream !== true || !isRecord(playback.urls)) {
		return undefined
	}
	const thumb = stringOrUndefined(playback.urls.thumbnail)
	return thumb === undefined || thumb === ''
		? undefined
		: { provider: stringOrUndefined(playback.provider), thumb }
}

/**
 * @description List-view cell: the video's still thumbnail (from the virtual `playback` field), or
 * its status.
 */
export function ThumbnailCell({
	rowData,
}: {
	rowData?: Record<string, unknown>
}): React.JSX.Element {
	const found = rowThumbnail(rowData?.playback)
	if (found !== undefined) {
		return (
			<span className="pvs" style={{ display: 'inline-block' }}>
				<img
					alt=""
					className="pvs-thumb pvs-cell-thumb"
					decoding="async"
					height={45}
					loading="lazy"
					src={sizedThumbnail(found.thumb, found.provider, 90)}
					width={80}
				/>
			</span>
		)
	}
	return (
		<span className="pvs">
			<StatusPill status={stringOrUndefined(rowData?.status)} />
		</span>
	)
}
