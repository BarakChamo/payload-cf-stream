/**
 * Framework-agnostic browser upload (no React): ask the plugin for a one-time upload URL, then send
 * the file directly to Cloudflare – a single POST for small files, resumable tus for large ones.
 */
import { Upload } from 'tus-js-client'

type CreateUploadResponse = {
  id: number | string
  method: 'post' | 'tus'
  tusChunkSize?: number
  uid: string
  uploadURL: string
}

export const uploadVideo = async (
  file: File,
  { apiBase = '/api', onProgress, title }: { apiBase?: string; onProgress?: (pct: number) => void; title?: string } = {},
): Promise<CreateUploadResponse> => {
  const res = await fetch(`${apiBase}/cf-stream-videos/upload`, {
    body: JSON.stringify({ filename: file.name, size: file.size, title }),
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  if (!res.ok) {
    throw new Error(`Could not start the upload (HTTP ${res.status})`)
  }
  const upload = (await res.json()) as CreateUploadResponse

  if (upload.method === 'post') {
    const form = new FormData()
    form.append('file', file)
    const response = await fetch(upload.uploadURL, { body: form, method: 'POST' })
    if (!response.ok) {
      throw new Error(`Upload failed (HTTP ${response.status})`)
    }
    onProgress?.(100)
  } else {
    await new Promise<void>((resolve, reject) => {
      new Upload(file, {
        chunkSize: upload.tusChunkSize,
        onError: reject,
        onProgress: (sent, total) => onProgress?.(Math.round((sent / total) * 100)),
        onSuccess: () => resolve(),
        retryDelays: [0, 1000, 3000, 5000],
        uploadUrl: upload.uploadURL,
      }).start()
    })
  }
  // The document (upload.id) moves to `ready` via webhook, the sync-pending job or POST /:id/sync.
  return upload
}
