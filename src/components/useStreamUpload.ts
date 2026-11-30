'use client'

import { useCallback, useRef, useState } from 'react'
import { Upload as TusUpload } from 'tus-js-client'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'

export type UploadState =
  | { error: string; phase: 'error' }
  | { phase: 'done'; result: CreateUploadResult }
  | { phase: 'idle' }
  | { phase: 'preparing' }
  | { loaded: number; paused: boolean; phase: 'uploading'; result: CreateUploadResult; total: number }

/** Uploads a file directly from the browser to Cloudflare (basic POST or resumable tus). */
export const useStreamUpload = (api: PluginApi) => {
  const [state, setState] = useState<UploadState>({ phase: 'idle' })
  const tusRef = useRef<null | TusUpload>(null)
  const xhrRef = useRef<null | XMLHttpRequest>(null)

  const start = useCallback(
    async (file: File, options: { id?: number | string; title?: string } = {}): Promise<CreateUploadResult | null> => {
      setState({ phase: 'preparing' })
      let result: CreateUploadResult
      try {
        result = await api.createUpload({ filename: file.name, id: options.id, size: file.size, title: options.title })
      } catch (err) {
        setState({ error: (err as Error).message, phase: 'error' })
        return null
      }
      setState({ loaded: 0, paused: false, phase: 'uploading', result, total: file.size })

      const onProgress = (loaded: number, total: number) =>
        setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev))

      try {
        if (result.method === 'tus') {
          await new Promise<void>((resolve, reject) => {
            const upload = new TusUpload(file, {
              chunkSize: result.tusChunkSize,
              metadata: { filename: file.name, filetype: file.type },
              onError: reject,
              onProgress,
              onSuccess: () => resolve(),
              retryDelays: [0, 1000, 3000, 5000, 10000],
              uploadSize: file.size,
              uploadUrl: result.uploadURL,
            })
            tusRef.current = upload
            upload.start()
          })
        } else {
          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            xhrRef.current = xhr
            xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total)
            xhr.onload = () =>
              xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (HTTP ${xhr.status})`))
            xhr.onerror = () => reject(new Error('Network error during upload'))
            xhr.onabort = () => reject(new Error('Upload cancelled'))
            const form = new FormData()
            form.append('file', file, file.name)
            xhr.open('POST', result.uploadURL)
            xhr.send(form)
          })
        }
      } catch (err) {
        setState({ error: (err as Error).message || 'Upload failed', phase: 'error' })
        return null
      } finally {
        tusRef.current = null
        xhrRef.current = null
      }
      setState({ phase: 'done', result })
      return result
    },
    [api],
  )

  const pause = useCallback(() => {
    void tusRef.current?.abort()
    setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: true } : prev))
  }, [])

  const resume = useCallback(() => {
    tusRef.current?.start()
    setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: false } : prev))
  }, [])

  const cancel = useCallback(() => {
    void tusRef.current?.abort(true)
    xhrRef.current?.abort()
    setState({ error: 'Upload cancelled', phase: 'error' })
  }, [])

  const reset = useCallback(() => setState({ phase: 'idle' }), [])

  return { cancel, canPause: Boolean(tusRef.current), pause, reset, resume, start, state }
}
