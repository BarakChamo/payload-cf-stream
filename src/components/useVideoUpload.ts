'use client'

import type { Upload as TusUpload } from 'tus-js-client'

import { useCallback, useRef, useState } from 'react'

import type { CreateUploadResult } from '../types.js'
import type { PluginApi } from './api.js'

import { ChunkedUpload } from './chunkedUpload.js'

export type UploadState =
  | { error: string; phase: 'error' }
  | { loaded: number; paused: boolean; phase: 'uploading'; result: CreateUploadResult; total: number }
  | { phase: 'done'; result: CreateUploadResult }
  | { phase: 'idle' }
  | { phase: 'preparing' }

type Pausable = { pause: () => void; resume: () => void }

/**
 * Uploads a file directly from the browser to the video provider, with whichever protocol the provider
 * chose: a multipart `post`, resumable `tus`, or `put-chunked`. `tus-js-client` is only loaded when a
 * tus upload starts.
 */
export const useVideoUpload = (api: PluginApi) => {
  const [state, setState] = useState<UploadState>({ phase: 'idle' })
  const pausableRef = useRef<null | Pausable>(null)
  const cancelRef = useRef<null | (() => void)>(null)

  const start = useCallback(
    async (
      file: File,
      options: { id?: number | string; provider?: string; title?: string } = {},
    ): Promise<CreateUploadResult | null> => {
      setState({ phase: 'preparing' })
      let result: CreateUploadResult
      try {
        result = await api.createUpload({
          filename: file.name,
          id: options.id,
          provider: options.provider,
          size: file.size,
          title: options.title,
        })
      } catch (err) {
        setState({ error: (err as Error).message, phase: 'error' })
        return null
      }
      setState({ loaded: 0, paused: false, phase: 'uploading', result, total: file.size })

      const onProgress = (loaded: number, total: number) =>
        setState((prev) => (prev.phase === 'uploading' ? { ...prev, loaded, total } : prev))
      const upload = result.upload

      try {
        if (upload.protocol === 'tus') {
          const { Upload } = await import('tus-js-client')
          await new Promise<void>((resolve, reject) => {
            const tus: TusUpload = new Upload(file, {
              // tus-js-client casts the option with Number(), so an explicit undefined would become NaN
              // (empty PATCH requests forever). Leave it out to keep the default: one request.
              ...(upload.chunkSize ? { chunkSize: upload.chunkSize } : {}),
              endpoint: upload.endpoint,
              headers: upload.headers,
              metadata: { filename: file.name, filetype: file.type, ...upload.metadata },
              onError: reject,
              onProgress,
              onSuccess: () => resolve(),
              retryDelays: [0, 1000, 3000, 5000, 10000],
              uploadSize: file.size,
              uploadUrl: upload.uploadUrl,
            })
            pausableRef.current = { pause: () => void tus.abort(), resume: () => tus.start() }
            cancelRef.current = () => {
              // Ask the server to discard the partial upload; not every tus server supports termination.
              tus.abort(true).catch(() => undefined)
              reject(new Error('Upload cancelled'))
            }
            tus.start()
          })
        } else if (upload.protocol === 'put-chunked') {
          const chunked = new ChunkedUpload({ chunkSize: upload.chunkSize, file, headers: upload.headers, onProgress, url: upload.url })
          await new Promise<void>((resolve, reject) => {
            let cancelled = false
            const run = () =>
              chunked.start().then(resolve, (err: Error) => {
                // A pause aborts the request in flight; only real failures (or a cancel) end the upload.
                if (cancelled || err.name !== 'AbortError') {
                  reject(cancelled ? new Error('Upload cancelled') : err)
                }
              })
            pausableRef.current = { pause: () => chunked.pause(), resume: () => void run() }
            cancelRef.current = () => {
              cancelled = true
              chunked.pause()
            }
            void run()
          })
        } else {
          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest()
            cancelRef.current = () => xhr.abort()
            xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded, e.total)
            xhr.onload = () =>
              xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (HTTP ${xhr.status})`))
            xhr.onerror = () => reject(new Error('Network error during upload'))
            xhr.onabort = () => reject(new Error('Upload cancelled'))
            const form = new FormData()
            form.append(upload.fieldName ?? 'file', file, file.name)
            xhr.open('POST', upload.url)
            xhr.send(form)
          })
        }
      } catch (err) {
        setState({ error: (err as Error).message || 'Upload failed', phase: 'error' })
        return null
      } finally {
        pausableRef.current = null
        cancelRef.current = null
      }
      setState({ phase: 'done', result })
      return result
    },
    [api],
  )

  const pause = useCallback(() => {
    pausableRef.current?.pause()
    setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: true } : prev))
  }, [])

  const resume = useCallback(() => {
    pausableRef.current?.resume()
    setState((prev) => (prev.phase === 'uploading' ? { ...prev, paused: false } : prev))
  }, [])

  const cancel = useCallback(() => {
    cancelRef.current?.()
    setState({ error: 'Upload cancelled', phase: 'error' })
  }, [])

  const reset = useCallback(() => setState({ phase: 'idle' }), [])

  return { cancel, canPause: Boolean(pausableRef.current), pause, reset, resume, start, state }
}
