'use client'

import { useConfig, useRowLabel } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import { videoDocId } from '../frontend/source.js'
import { isRecord, stringOrUndefined } from './guards.js'
import { sizedThumbnail, StatusPill } from './ui.js'
import { useT } from './useT.js'

/** @description What the label shows of a video document. */
interface Preview {
	provider?: string
	status?: string
	/** @description The still thumbnail, once the video can stream. */
	thumb?: string
	title?: string
}

/** @description A non-empty string, else `undefined`. */
const text = (value: unknown): string | undefined => {
	const s = stringOrUndefined(value)
	return s === '' ? undefined : s
}

/** @description The label's preview of a video document (populated, or read from the REST API). */
const toPreview = (doc: unknown): null | Preview => {
	if (!isRecord(doc)) {
		return null
	}
	const playback = isRecord(doc.playback) ? doc.playback : undefined
	const urls = isRecord(playback?.urls) ? playback.urls : undefined
	return {
		provider: stringOrUndefined(playback?.provider),
		status: stringOrUndefined(doc.status),
		thumb: playback?.readyToStream === true ? text(urls?.thumbnail) : undefined,
		title: text(doc.title),
	}
}

/** @description `03 ` for the third row; nothing without a row number. */
const rowPrefix = (rowNumber: number | undefined): string =>
	typeof rowNumber === 'number' ? `${String(rowNumber + 1).padStart(2, '0')} ` : ''

/** @description The REST URL of the selected video document, if one is selected. */
const documentUrl = (apiBase: string, collectionSlug: string, id: null | number | string) =>
	id === null ? null : `${apiBase}/${collectionSlug}/${encodeURIComponent(String(id))}?depth=0`

/** @description The fetched preview, if it is of the document the label shows now. */
const currentFetch = (
	fetched: null | { preview: null | Preview; url: string },
	url: null | string,
): null | Preview => (url !== null && fetched?.url === url ? fetched.preview : null)

/** @description The row label's context, as optional: Lexical and blocks fields fill it differently. */
interface RowLabel {
	data?: null | { caption?: unknown; video?: unknown }
	rowNumber?: number
}

/** @description The parts of the client config read here, as optional across Payload versions. */
interface ConfigRoutes {
	config: { routes?: { api?: string }; serverURL?: string }
}

/** @description The REST API base from the client config. */
const useApiBase = (): string => {
	const { config }: ConfigRoutes = useConfig()
	return `${config.serverURL ?? ''}${config.routes?.api ?? '/api'}`
}

/**
 * @description Row label for the video block in blocks fields and Lexical: shows the selected video's thumbnail,
 * title and status so editors can tell blocks apart without expanding them.
 */
export function VideoBlockLabel(props: {
	clientProps?: { collectionSlug?: string }
	collectionSlug?: string
}): React.JSX.Element {
	const collectionSlug = props.collectionSlug ?? props.clientProps?.collectionSlug ?? 'videos'
	const rowLabel: RowLabel = useRowLabel<{ caption?: string; video?: unknown }>()
	const { data, rowNumber } = rowLabel
	const apiBase = useApiBase()
	const t = useT()
	const video = data?.video
	const id = videoDocId(video)
	// A populated relationship carries its title; otherwise the document is fetched.
	const populated = id !== null && isRecord(video) && 'title' in video
	const fetchUrl = populated ? null : documentUrl(apiBase, collectionSlug, id)
	const [fetched, setFetched] = useState<null | { preview: null | Preview; url: string }>(null)

	useEffect(() => {
		// Aborting an unused controller is a no-op, so every run returns the same cleanup.
		const controller = new AbortController()
		if (fetchUrl !== null) {
			fetch(fetchUrl, { credentials: 'include', signal: controller.signal })
				.then(async (res): Promise<unknown> => (res.ok ? res.json() : null))
				.then((doc) => {
					setFetched({ preview: toPreview(doc), url: fetchUrl })
				})
				.catch(() => {
					// Aborted, or no access: the label shows no preview.
				})
		}
		return () => {
			controller.abort()
		}
	}, [fetchUrl])

	const preview = populated ? toPreview(video) : currentFetch(fetched, fetchUrl)
	const title =
		text(data?.caption) ??
		preview?.title ??
		t(id === null ? 'payload-video-streaming:blockNoVideo' : 'payload-video-streaming:blockVideo')
	const number = rowPrefix(rowNumber)
	const pending = preview?.status ?? ''

	return (
		<span className="pvs pvs-block-label" data-video-block-label="">
			{preview?.thumb === undefined ? null : (
				<img
					alt=""
					className="pvs-thumb pvs-block-label__thumb"
					decoding="async"
					height={27}
					loading="lazy"
					src={sizedThumbnail(preview.thumb, preview.provider, 54)}
					width={48}
				/>
			)}
			<span className="pvs-block-label__title">
				{number}
				{title}
			</span>
			{pending !== '' && pending !== 'ready' ? <StatusPill status={pending} /> : null}
		</span>
	)
}
