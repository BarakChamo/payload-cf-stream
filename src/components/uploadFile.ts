'use client'

import type { Upload as TusUpload } from 'tus-js-client'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'
import { ChunkedUpload } from './chunkedUpload.js'
import { errorMessage } from './errorMessage.js'
import { isRecord } from './guards.js'

export interface VideoUploadOptions {
	/** @description Replace the video of this document instead of creating one. */
	id?: number | string
	/** @description Provider id for a new document. Default: the plugin's default provider. */
	provider?: string
	title?: string
	/**
	 * @description With `watermarks`: a watermark id, or `null` for none. Default: the plugin's
	 * default watermark.
	 */
	watermark?: null | number | string
}

export interface VideoUploadCallbacks {
	/** @description The document and provider upload exist; the file starts sending. */
	onCreated?: (result: CreateUploadResult) => void
	onProgress?: (loaded: number, total: number) => void
}

export interface VideoUploadController {
	/** @description Stops the upload for good; `done` rejects with "Upload cancelled". */
	cancel: () => void
	/**
	 * @description Whether `pause()` works for this upload's protocol (all but one-shot `post`).
	 * Known once created.
	 */
	readonly canPause: boolean
	/** @description Resolves when the file has reached the provider (processing continues there). */
	readonly done: Promise<CreateUploadResult>
	pause: () => void
	resume: () => void
}

const cancelled = () => new Error('Upload cancelled')

/**
 * @description Uploads a file from the browser straight to the video provider, without React:
 * creates the document through `POST /upload`, then sends the file with whichever protocol the
 * provider chose (a multipart `post`, resumable `tus` or `put-chunked`). `tus-js-client` is loaded
 * only when a tus upload starts.
 */
export const uploadVideoFile = (
	api: PluginApi,
	file: File,
	options: VideoUploadOptions = {},
	callbacks: VideoUploadCallbacks = {},
): VideoUploadController => {
	let pausable: null | { pause: () => void; resume: () => void } = null
	let abort: null | (() => void) = null
	let isCancelled = false
	let paused = false
	let canPause = false

	const run = async (): Promise<CreateUploadResult> => {
		const result = await api.createUpload({
			filename: file.name,
			id: options.id,
			provider: options.provider,
			size: file.size,
			title: options.title,
			type: file.type || undefined,
			...(options.watermark === undefined ? {} : { watermark: options.watermark }),
		})
		if (isCancelled) {
			throw cancelled()
		}
		callbacks.onCreated?.(result)
		const onProgress = (loaded: number, total: number) => {
			callbacks.onProgress?.(loaded, total)
		}
		const upload = result.upload

		if (upload.protocol === 'tus') {
			const { Upload } = await import('tus-js-client')
			await new Promise<void>((resolve, reject) => {
				const tus: TusUpload = new Upload(file, {
					// Tus-js-client casts the option with Number(), so an explicit undefined would become NaN
					// (empty PATCH requests forever). Leave it out to keep the default: one request.
					...(typeof upload.chunkSize === 'number' &&
					upload.chunkSize !== 0 &&
					!Number.isNaN(upload.chunkSize)
						? { chunkSize: upload.chunkSize }
						: {}),
					endpoint: upload.endpoint,
					headers: upload.headers,
					metadata: { filename: file.name, filetype: file.type, ...upload.metadata },
					onError: reject,
					onProgress,
					onSuccess: () => {
						resolve()
					},
					retryDelays: [0, 1000, 3000, 5000, 10_000],
					uploadSize: file.size,
					uploadUrl: upload.uploadUrl,
				})
				pausable = {
					pause: () => {
						void tus.abort()
					},
					resume: () => {
						tus.start()
					},
				}
				abort = () => {
					// Ask the server to discard the partial upload; not every tus server supports termination.
					tus.abort(true).catch(() => {
						// Termination is best-effort.
					})
					reject(cancelled())
				}
				canPause = true
				if (!paused) {
					tus.start()
				}
			})
		} else if (upload.protocol === 'put-chunked') {
			const chunked = new ChunkedUpload({
				chunkSize: upload.chunkSize,
				file,
				headers: upload.headers,
				onProgress,
				url: upload.url,
			})
			await new Promise<void>((resolve, reject) => {
				const start = async () =>
					chunked.start().then(resolve, (error: unknown) => {
						// A pause aborts the request in flight; only real failures (or a cancel) end the upload.
						if (isCancelled || !isRecord(error) || error.name !== 'AbortError') {
							if (isCancelled) {
								reject(cancelled())
							} else {
								reject(error instanceof Error ? error : new Error(errorMessage(error)))
							}
						}
					})
				pausable = {
					pause: () => {
						chunked.pause()
					},
					resume: () => {
						void start()
					},
				}
				abort = () => {
					chunked.pause()
					reject(cancelled())
				}
				canPause = true
				if (!paused) {
					void start()
				}
			})
		} else {
			await new Promise<void>((resolve, reject) => {
				const xhr = new XMLHttpRequest()
				abort = () => {
					xhr.abort()
				}
				xhr.upload.addEventListener('progress', (e) => {
					if (e.lengthComputable) {
						onProgress(e.loaded, e.total)
					}
				})
				xhr.addEventListener('load', () => {
					if (xhr.status >= 200 && xhr.status < 300) {
						resolve()
					} else {
						reject(new Error(`Upload failed (HTTP ${xhr.status})`))
					}
				})
				xhr.addEventListener('error', () => {
					reject(new Error('Network error during upload'))
				})
				xhr.addEventListener('abort', () => {
					reject(cancelled())
				})
				const form = new FormData()
				form.append(
					upload.fieldName ?? 'file',
					file,
					typeof upload.fileName === 'string' && upload.fileName !== ''
						? upload.fileName
						: file.name,
				)
				xhr.open('POST', upload.url)
				xhr.send(form)
			})
		}
		return result
	}

	const done = run().finally(() => {
		pausable = null
		abort = null
	})

	return {
		cancel() {
			isCancelled = true
			abort?.()
		},
		get canPause() {
			return canPause
		},
		done,
		pause() {
			paused = true
			pausable?.pause()
		},
		resume() {
			paused = false
			pausable?.resume()
		},
	}
}
