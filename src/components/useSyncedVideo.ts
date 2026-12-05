'use client'

import { useForm } from '@payloadcms/ui'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { VideoDoc } from '../types.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'

const FIELDS_FROM_SYNC = [
	// Two-step providers (Mux) learn these on sync; a stale form value would overwrite them on save.
	'assetId',
	'playbackId',
	'uploadId',
	'status',
	'readyToStream',
	'progress',
	'duration',
	'width',
	'height',
	'size',
	'uploadedAt',
	'readyAt',
	'lastSyncedAt',
	'signedPlayback',
] as const

/** @description The id of a document's watermark (populated or not). */
const watermarkId = (watermark: VideoDoc['watermark']) =>
	(typeof watermark === 'object' ? watermark?.id : watermark) ?? null

/**
 * @description Whether the video is still on its way to ready (an upload or asset exists, no
 * error).
 */
const isPending = ({
	id,
	pendingUpload,
	ready,
	status,
	uid,
}: {
	id: number | string | undefined
	pendingUpload: string | undefined
	ready: boolean
	status: null | string
	uid: string | undefined
}): boolean =>
	id !== undefined &&
	id !== '' &&
	id !== 0 &&
	((uid !== undefined && uid !== '') || (pendingUpload !== undefined && pendingUpload !== '')) &&
	!ready &&
	status !== 'error'

/**
 * @description Re-reads the video from its provider (`POST /:id/sync`) into the form; `synced` is
 * the last document read.
 */
export const useSyncedVideo = ({
	api,
	id,
	watermarks,
}: {
	api: PluginApi
	id: number | string | undefined
	watermarks: boolean | undefined
}) => {
	const { dispatchFields } = useForm()
	const [synced, setSynced] = useState<null | Partial<VideoDoc>>(null)
	const [syncError, setSyncError] = useState<null | string>(null)

	const applyDoc = useCallback(
		(doc: VideoDoc) => {
			setSynced(doc)
			for (const path of FIELDS_FROM_SYNC) {
				dispatchFields({ type: 'UPDATE', path, value: doc[path] ?? null })
			}
			if (watermarks === true) {
				// A replacement may have another watermark.
				dispatchFields({ type: 'UPDATE', path: 'watermark', value: watermarkId(doc.watermark) })
			}
		},
		[dispatchFields, watermarks],
	)

	const sync = useCallback(async () => {
		if (id === undefined || id === '' || id === 0) {
			return
		}
		try {
			const { doc } = await api.sync(id)
			applyDoc(doc)
			setSyncError(null)
		} catch (error_) {
			setSyncError(errorMessage(error_))
		}
	}, [api, applyDoc, id])

	return { sync, syncError, synced }
}

/**
 * @description Calls `sync` by polling while the video is pending (works without webhooks, e.g. on
 * localhost). The loop restarts when the video's state changes.
 */
export const usePollWhilePending = (
	sync: () => Promise<void>,
	{
		id,
		pendingUpload,
		pollIntervalMs,
		ready,
		status,
		uid,
	}: {
		id: number | string | undefined
		pendingUpload: string | undefined
		pollIntervalMs: number
		ready: boolean
		status: null | string
		uid: string | undefined
	},
): void => {
	// Keep the latest sync in a ref so form re-renders don't tear down the polling loop.
	const syncRef = useRef(sync)
	useEffect(() => {
		syncRef.current = sync
	}, [sync])

	useEffect(() => {
		let cancelled = false
		let timer: ReturnType<typeof setTimeout> | undefined
		const tick = async () => {
			await syncRef.current()
			if (!cancelled) {
				timer = setTimeout(() => {
					void tick()
				}, pollIntervalMs)
			}
		}
		if (isPending({ id, pendingUpload, ready, status, uid })) {
			timer = setTimeout(() => {
				void tick()
			}, 750)
		}
		return () => {
			cancelled = true
			clearTimeout(timer)
		}
	}, [id, uid, pendingUpload, ready, status, pollIntervalMs])
}
