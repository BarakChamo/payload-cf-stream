'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'
import { uploadVideoFile } from './uploadFile.js'
import type { VideoUploadController } from './uploadFile.js'

export type QueuedUploadStatus = 'cancelled' | 'done' | 'error' | 'paused' | 'queued' | 'uploading'

export interface QueuedUpload {
	error?: string
	file: File
	/** @description Stable key for lists. */
	key: string
	loaded: number
	/** @description Set once the document exists. */
	result?: CreateUploadResult
	status: QueuedUploadStatus
	total: number
}

export interface UploadQueueOptions {
	/** @description Uploads running at once. Default 3. */
	concurrency?: number
	/** @description Called when a file has reached the provider. */
	onUploaded?: (result: CreateUploadResult, file: File) => void
	/** @description Provider id for the new documents. Default: the plugin's default provider. */
	provider?: string
	/**
	 * @description Watermark for the new documents: an id, or `null` for none. Default: the plugin's
	 * default.
	 */
	watermark?: null | number | string
}

const keyCounter = { last: 0 }

/** @description A key no other queued item (in any queue on the page) has. */
const nextUploadKey = (): string => {
	keyCounter.last += 1
	return `upload-${keyCounter.last}`
}

/**
 * @description Uploads several files, `concurrency` at a time, each to its own new document (titled after the
 * file). Every item can be paused, resumed, cancelled and retried on its own.
 */
export const useUploadQueue = (
	api: PluginApi,
	{ concurrency = 3, onUploaded, provider, watermark }: UploadQueueOptions = {},
) => {
	const [items, setItems] = useState<QueuedUpload[]>([])
	const controllers = useRef(new Map<string, VideoUploadController>())
	const onUploadedRef = useRef(onUploaded)
	useEffect(() => {
		onUploadedRef.current = onUploaded
	}, [onUploaded])

	const patch = useCallback((key: string, change: Partial<QueuedUpload>) => {
		setItems((prev) => prev.map((item) => (item.key === key ? { ...item, ...change } : item)))
	}, [])

	const begin = useCallback(
		(item: QueuedUpload) => {
			const controller = uploadVideoFile(
				api,
				item.file,
				{ provider, watermark },
				{
					onCreated: (result) => {
						patch(item.key, { result })
					},
					onProgress: (loaded, total) => {
						patch(item.key, { loaded, total })
					},
				},
			)
			controllers.current.set(item.key, controller)
			controller.done.then(
				(result) => {
					patch(item.key, { loaded: item.file.size, result, status: 'done' })
					onUploadedRef.current?.(result, item.file)
				},
				(error: unknown) => {
					setItems((prev) =>
						prev.map((i) =>
							i.key === item.key && i.status !== 'cancelled'
								? { ...i, error: errorMessage(error) || 'Upload failed', status: 'error' }
								: i,
						),
					)
				},
			)
			void controller.done
				.catch(() => {
					// Handled above; this chain only forgets the controller.
				})
				.finally(() => {
					controllers.current.delete(item.key)
				})
		},
		[api, patch, provider, watermark],
	)

	// Start queued items while fewer than `concurrency` are running (paused uploads keep their slot).
	useEffect(() => {
		const active = items.filter((i) => i.status === 'uploading' || i.status === 'paused').length
		const free = Math.max(0, concurrency - active)
		const next = items.filter((i) => i.status === 'queued').slice(0, free)
		if (next.length === 0) {
			return
		}
		const keys = new Set(next.map((i) => i.key))
		// oxlint-disable-next-line react/set-state-in-effect -- the queue's scheduler: marking the items it starts in the same pass keeps the concurrency count right
		setItems((prev) => prev.map((i) => (keys.has(i.key) ? { ...i, status: 'uploading' } : i)))
		for (const item of next) {
			begin(item)
		}
	}, [begin, concurrency, items])

	// Stop everything still running when the component goes away.
	useEffect(() => {
		const running = controllers.current
		return () => {
			for (const controller of running.values()) {
				controller.cancel()
			}
		}
	}, [])

	const add = useCallback((files: File[] | FileList) => {
		const added = [...files].map((file): QueuedUpload => ({
			file,
			key: nextUploadKey(),
			loaded: 0,
			status: 'queued',
			total: file.size,
		}))
		setItems((prev) => [...prev, ...added])
	}, [])

	const pause = useCallback(
		(key: string) => {
			controllers.current.get(key)?.pause()
			patch(key, { status: 'paused' })
		},
		[patch],
	)

	const resume = useCallback(
		(key: string) => {
			controllers.current.get(key)?.resume()
			patch(key, { status: 'uploading' })
		},
		[patch],
	)

	const cancel = useCallback(
		(key: string) => {
			controllers.current.get(key)?.cancel()
			patch(key, { status: 'cancelled' })
		},
		[patch],
	)

	/** @description Uploads a failed or cancelled file again, as a new document. */
	const retry = useCallback(
		(key: string) => {
			patch(key, { error: undefined, loaded: 0, result: undefined, status: 'queued' })
		},
		[patch],
	)

	/** @description Removes finished, failed and cancelled items from the list. */
	const clearFinished = useCallback(() => {
		setItems((prev) =>
			prev.filter(
				(i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'paused',
			),
		)
	}, [])

	return { add, cancel, clearFinished, items, pause, resume, retry }
}
