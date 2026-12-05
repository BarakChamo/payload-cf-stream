'use client'

import { useCallback, useRef, useState } from 'react'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'
import { uploadVideoFile } from './uploadFile.js'
import type { VideoUploadController, VideoUploadOptions } from './uploadFile.js'

export type UploadState =
	| { error: string; phase: 'error' }
	| {
			loaded: number
			paused: boolean
			phase: 'uploading'
			result: CreateUploadResult
			total: number
	  }
	| { phase: 'done'; result: CreateUploadResult }
	| { phase: 'idle' }
	| { phase: 'preparing' }

/**
 * @description Uploads a file directly from the browser to the video provider, with whichever
 * protocol the provider chose: a multipart `post`, resumable `tus` or `put-chunked` (see
 * `uploadVideoFile`), as React state.
 */
export const useVideoUpload = (api: PluginApi) => {
	const [state, setState] = useState<UploadState>({ phase: 'idle' })
	const controllerRef = useRef<null | VideoUploadController>(null)
	// The controller in flight, also as state: render reads its `canPause` (a live getter).
	const [controller, setController] = useState<null | VideoUploadController>(null)

	const start = useCallback(
		async (file: File, options: VideoUploadOptions = {}): Promise<CreateUploadResult | null> => {
			setState({ phase: 'preparing' })
			const upload = uploadVideoFile(api, file, options, {
				onCreated: (result) => {
					setState({ loaded: 0, paused: false, phase: 'uploading', result, total: file.size })
				},
				onProgress: (loaded, total) => {
					setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev))
				},
			})
			controllerRef.current = upload
			setController(upload)
			const result = await upload.done.then(
				(done) => {
					setState({ phase: 'done', result: done })
					return done
				},
				(error: unknown) => {
					setState({ error: errorMessage(error) || 'Upload failed', phase: 'error' })
					return null
				},
			)
			if (controllerRef.current === upload) {
				controllerRef.current = null
			}
			setController((current) => (current === upload ? null : current))
			return result
		},
		[api],
	)

	const pause = useCallback(() => {
		controllerRef.current?.pause()
		setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: true } : prev))
	}, [])

	const resume = useCallback(() => {
		controllerRef.current?.resume()
		setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: false } : prev))
	}, [])

	const cancel = useCallback(() => {
		controllerRef.current?.cancel()
		setState({ error: 'Upload cancelled', phase: 'error' })
	}, [])

	const reset = useCallback(() => {
		setState({ phase: 'idle' })
	}, [])

	return {
		cancel,
		canPause: Boolean(controller?.canPause),
		pause,
		reset,
		resume,
		start,
		state,
	}
}
