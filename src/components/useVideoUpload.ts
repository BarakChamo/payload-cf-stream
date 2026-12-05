'use client'

import { useCallback, useRef, useState } from 'react'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'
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

	const start = useCallback(
		async (file: File, options: VideoUploadOptions = {}): Promise<CreateUploadResult | null> => {
			setState({ phase: 'preparing' })
			const controller = uploadVideoFile(api, file, options, {
				onCreated: (result) => {
					setState({ loaded: 0, paused: false, phase: 'uploading', result, total: file.size })
				},
				onProgress: (loaded, total) => {
					setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev))
				},
			})
			controllerRef.current = controller
			try {
				const result = await controller.done
				setState({ phase: 'done', result })
				return result
			} catch (error) {
				setState({ error: (error as Error).message || 'Upload failed', phase: 'error' })
				return null
			} finally {
				if (controllerRef.current === controller) {
					controllerRef.current = null
				}
			}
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
		canPause: Boolean(controllerRef.current?.canPause),
		pause,
		reset,
		resume,
		start,
		state,
	}
}
