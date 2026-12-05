/**
 * @description Framework-agnostic browser upload (no React): ask the plugin for an upload, then
 * send the file directly to the video provider with the protocol it chose – a single POST,
 * resumable tus, or chunked PUTs. (`useVideoUpload` from `payload-video-streaming/client` does all
 * of this for React.)
 */
import type { CreateUploadResult } from 'payload-video-streaming'
import { ChunkedUpload } from 'payload-video-streaming/client'

/** @description A light check that the plugin answered with an upload, not an error page. */
const isCreateUploadResult = (value: unknown): value is CreateUploadResult =>
	typeof value === 'object' && value !== null && 'upload' in value

export const uploadVideo = async (
	file: File,
	{
		apiBase = '/api',
		onProgress,
		title,
	}: { apiBase?: string; onProgress?: (pct: number) => void; title?: string } = {},
): Promise<CreateUploadResult> => {
	const res = await fetch(`${apiBase}/videos/upload`, {
		body: JSON.stringify({ filename: file.name, size: file.size, title }),
		credentials: 'include',
		headers: { 'Content-Type': 'application/json' },
		method: 'POST',
	})
	if (!res.ok) {
		throw new Error(`Could not start the upload (HTTP ${res.status})`)
	}
	const result: unknown = await res.json()
	if (!isCreateUploadResult(result)) {
		throw new Error('Unexpected response from the upload endpoint')
	}
	const { upload } = result
	const progress = (sent: number, total: number) => onProgress?.(Math.round((sent / total) * 100))

	if (upload.protocol === 'post') {
		const form = new FormData()
		form.append(upload.fieldName ?? 'file', file)
		const response = await fetch(upload.url, { body: form, method: 'POST' })
		if (!response.ok) {
			throw new Error(`Upload failed (HTTP ${response.status})`)
		}
		onProgress?.(100)
	} else if (upload.protocol === 'tus') {
		// Loaded only when needed.
		const { Upload } = await import('tus-js-client')
		await new Promise<void>((resolve, reject) => {
			new Upload(file, {
				chunkSize: upload.chunkSize,
				endpoint: upload.endpoint,
				headers: upload.headers,
				metadata: { filename: file.name, filetype: file.type, ...upload.metadata },
				onError: reject,
				onProgress: progress,
				onSuccess: () => {
					resolve()
				},
				retryDelays: [0, 1000, 3000, 5000],
				uploadUrl: upload.uploadUrl,
			}).start()
		})
	} else {
		await new ChunkedUpload({
			chunkSize: upload.chunkSize,
			file,
			headers: upload.headers,
			onProgress: progress,
			url: upload.url,
		}).start()
	}
	// The document (result.id) moves to `ready` via webhook, the sync-pending job or POST /:id/sync.
	return result
}
