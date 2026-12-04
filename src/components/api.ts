'use client'

import type { CaptionTrack, Downloads, DownloadType } from '../core/provider.js'
import type { CreateUploadResult, VideoDoc, VideoPlayback, WebhookStatus } from '../types.js'

/** Error from the plugin's REST endpoints, with the HTTP status. */
export class VideoApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** Minimal typed client for the plugin's REST endpoints, used by the admin components. */
export const createPluginApi = (apiBase: string, collectionSlug: string) => {
  const base = `${apiBase.replace(/\/+$/, '')}/${collectionSlug}`

  const call = async <T,>(path: string, init: RequestInit = {}): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      credentials: 'include',
      ...init,
      headers: {
        ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    })
    const text = await res.text()
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    if (!res.ok) {
      const message =
        (json.errors as { message?: string }[] | undefined)?.[0]?.message ?? `Request failed (HTTP ${res.status})`
      throw new VideoApiError(message, res.status)
    }
    return json as T
  }

  return {
    captions: (id: number | string) => call<{ captions: CaptionTrack[] }>(`/${id}/captions`),
    createDownload: (id: number | string, type: DownloadType) =>
      call<{ downloads: Downloads }>(`/${id}/downloads`, { body: JSON.stringify({ type }), method: 'POST' }),
    createUpload: (body: { filename: string; id?: number | string; provider?: string; size: number; title?: string; type?: string }) =>
      call<CreateUploadResult>('/upload', { body: JSON.stringify(body), method: 'POST' }),
    deleteCaption: (id: number | string, language: string) =>
      call<{ captions: CaptionTrack[] }>(`/${id}/captions/${encodeURIComponent(language)}`, { method: 'DELETE' }),
    deleteDownload: (id: number | string, type: DownloadType) =>
      call<{ downloads: Downloads }>(`/${id}/downloads/${type}`, { method: 'DELETE' }),
    downloads: (id: number | string) => call<{ downloads: Downloads }>(`/${id}/downloads`),
    /** Reads a video document (collection read access applies). */
    get: (id: number | string) => call<VideoDoc>(`/${id}?depth=0`),
    generateCaption: (id: number | string, language: string) =>
      call<{ captions: CaptionTrack[] }>(`/${id}/captions/${encodeURIComponent(language)}/generate`, { method: 'POST' }),
    importFromUrl: (url: string, title?: string, provider?: string) =>
      call<{ doc: VideoDoc }>('/import', { body: JSON.stringify({ provider, title, url }), method: 'POST' }),
    playback: (id: number | string) => call<VideoPlayback>(`/${id}/playback`),
    /** Generated thumbnails editors can choose as the poster (providers with `posterFrame: 'choices'`). */
    posterChoices: (id: number | string) => call<{ choices: string[] }>(`/${id}/poster-choices`),
    sync: (id: number | string) => call<{ doc: VideoDoc }>(`/${id}/sync`, { method: 'POST' }),
    webhookStatus: () => call<{ providers: WebhookStatus[] }>('/webhooks/status'),
    uploadCaption: (id: number | string, language: string, file: File) => {
      const form = new FormData()
      form.append('file', file, file.name)
      return call<{ captions: CaptionTrack[] }>(`/${id}/captions/${encodeURIComponent(language)}`, { body: form, method: 'PUT' })
    },
  }
}

export type PluginApi = ReturnType<typeof createPluginApi>
