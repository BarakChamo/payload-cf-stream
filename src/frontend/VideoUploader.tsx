'use client'

import React, { useEffect, useMemo, useRef, useState } from 'react'

import { createPluginApi } from '../components/api.js'
import { errorMessage } from '../components/errorMessage.js'
import { uploadVideoFile } from '../components/uploadFile.js'
import type { VideoUploadController } from '../components/uploadFile.js'
import type { CreateUploadResult, VideoDoc } from '../types.js'
import { text } from './playerOptions.js'
import { DefaultStatus } from './UploaderStatus.js'
import { useVideoStatus } from './useVideoStatus.js'
import type { UseVideoStatusResult } from './useVideoStatus.js'

export type VideoUploaderState =
	| { doc: null | VideoDoc; id: number | string; phase: 'processing' }
	| { doc: VideoDoc; id: number | string; phase: 'ready' }
	| { error: string; id?: number | string; phase: 'error' }
	| { canPause: boolean; loaded: number; paused: boolean; phase: 'uploading'; total: number }
	| { phase: 'idle' }

export interface VideoUploaderControls {
	cancel: () => void
	pause: () => void
	/** @description Back to an empty form, for another upload. */
	reset: () => void
	resume: () => void
}

export interface VideoUploaderProps {
	/** @description `accept` of the file input. Default: video files. */
	accept?: string
	/** @description REST API base. Default `/api`. */
	apiRoute?: string
	/**
	 * @description Replace a custom UI: receives the state and controls (the form still handles file
	 * picking).
	 */
	children?: (state: VideoUploaderState, controls: VideoUploaderControls) => React.ReactNode
	className?: string
	/** @description Default `videos`. */
	collectionSlug?: string
	/**
	 * @description Refuse larger files in the browser, before anything is uploaded. Mirror `upload.maxFileSize`
	 * (the server enforces it either way).
	 */
	maxFileSize?: number
	/** @description The upload failed, or the provider couldn't process the video. */
	onError?: (error: string) => void
	/** @description The video finished processing and can be played. */
	onReady?: (doc: VideoDoc) => void
	/** @description The file reached the provider; processing starts. */
	onUploaded?: (result: CreateUploadResult) => void
	/** @description Provider id. Default: the plugin's default provider. */
	provider?: string
	/** @description Show a title input. Default true (the file name is used when it's left empty). */
	showTitle?: boolean
	/** @description Poll with `POST /:id/sync` while processing (see `useVideoStatus`). Default false. */
	sync?: boolean
}

const formatMB = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** @description Why the provider could not process the video. */
const processingError = (doc: VideoDoc): string =>
	text(doc.error?.message) ?? 'The video could not be processed'

/** @description The upload's state once the polled document is ready or failed; else as it is. */
const settledView = (
	state: VideoUploaderState,
	status: UseVideoStatusResult,
): VideoUploaderState => {
	if (state.phase !== 'processing' || !status.doc) {
		return state
	}
	if (status.status === 'ready') {
		return { doc: status.doc, id: state.id, phase: 'ready' }
	}
	if (status.status === 'error') {
		return { error: processingError(status.doc), id: state.id, phase: 'error' }
	}
	// While processing, the doc comes from `status`.
	return { ...state, doc: status.doc }
}

/**
 * @description An upload form for your site's frontend, e.g. members uploading their own videos:
 * pick a file, optionally a title, then follow the upload and the provider's processing until the
 * video is ready. Uses the logged-in user's session, so collection access and the plugin's upload
 * rules apply. Unstyled: target the `pvs-uploader*` class names or `data-phase`, or render your own
 * UI with `children`.
 */
export function VideoUploader({
	accept = 'video/*',
	apiRoute = '/api',
	children,
	className,
	collectionSlug = 'videos',
	maxFileSize,
	onError,
	onReady,
	onUploaded,
	provider,
	showTitle = true,
	sync = false,
}: VideoUploaderProps): React.JSX.Element {
	const api = useMemo(() => createPluginApi(apiRoute, collectionSlug), [apiRoute, collectionSlug])
	const [state, setState] = useState<VideoUploaderState>({ phase: 'idle' })
	const [file, setFile] = useState<File | null>(null)
	const [title, setTitle] = useState('')
	// The upload in flight (state, so the controls handed to render props can use it).
	const [controller, setController] = useState<null | VideoUploadController>(null)
	const processingId = state.phase === 'processing' ? state.id : null
	const status = useVideoStatus(processingId, { apiRoute, collectionSlug, sync })
	const callbacks = useRef({ onError, onReady, onUploaded })
	useEffect(() => {
		callbacks.current = { onError, onReady, onUploaded }
	}, [onError, onReady, onUploaded])
	const notified = useRef<null | number | string>(null)

	// Settled once the polled document is ready or failed (derived in `settledView`); tell the page once.
	useEffect(() => {
		if (processingId === null || !status.doc || notified.current === processingId) {
			return
		}
		if (status.status === 'ready') {
			notified.current = processingId
			callbacks.current.onReady?.(status.doc)
		} else if (status.status === 'error') {
			notified.current = processingId
			callbacks.current.onError?.(processingError(status.doc))
		}
	}, [processingId, status.doc, status.status])

	const view = settledView(state, status)

	useEffect(
		() => () => {
			controller?.cancel()
		},
		[controller],
	)

	const fail = (error: string) => {
		setState({ error, phase: 'error' })
		callbacks.current.onError?.(error)
	}

	const submit = async (event: React.SyntheticEvent) => {
		event.preventDefault()
		if (!file) {
			return
		}
		if (maxFileSize !== undefined && file.size > maxFileSize) {
			fail(`This file is ${formatMB(file.size)}; the limit is ${formatMB(maxFileSize)}.`)
			return
		}
		setState({ canPause: false, loaded: 0, paused: false, phase: 'uploading', total: file.size })
		const upload = uploadVideoFile(
			api,
			file,
			{ provider, title: title.trim() || undefined },
			{
				onCreated: (result) => {
					setState((prev) =>
						prev.phase === 'uploading'
							? { ...prev, canPause: result.upload.protocol !== 'post' }
							: prev,
					)
				},
				onProgress: (loaded, total) => {
					setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev))
				},
			},
		)
		setController(upload)
		await upload.done.then(
			(result) => {
				callbacks.current.onUploaded?.(result)
				setState({ doc: null, id: result.id, phase: 'processing' })
			},
			(error: unknown) => {
				fail(errorMessage(error) || 'Upload failed')
			},
		)
		setController(null)
	}

	const controls: VideoUploaderControls = {
		cancel: () => {
			controller?.cancel()
		},
		pause: () => {
			controller?.pause()
			setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: true } : prev))
		},
		reset: () => {
			setFile(null)
			setTitle('')
			setState({ phase: 'idle' })
		},
		resume: () => {
			controller?.resume()
			setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: false } : prev))
		},
	}

	const busy = view.phase === 'uploading' || view.phase === 'processing'

	return (
		<form
			className={['pvs-uploader', className].filter(Boolean).join(' ')}
			data-phase={view.phase}
			onSubmit={(event) => {
				void submit(event)
			}}
		>
			{view.phase === 'idle' || view.phase === 'error' ? (
				<>
					<input
						accept={accept}
						aria-label="Video file"
						className="pvs-uploader-file"
						name="file"
						onChange={(e) => {
							setFile(e.target.files?.[0] ?? null)
						}}
						required
						type="file"
					/>
					{showTitle && (
						<input
							aria-label="Title"
							className="pvs-uploader-title"
							name="title"
							onChange={(e) => {
								setTitle(e.target.value)
							}}
							placeholder="Title (optional)"
							value={title}
						/>
					)}
					<button className="pvs-uploader-submit" disabled={!file || busy} type="submit">
						Upload
					</button>
				</>
			) : null}
			{children ? children(view, controls) : <DefaultStatus controls={controls} state={view} />}
		</form>
	)
}
