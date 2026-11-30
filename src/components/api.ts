'use client'

import type { CFStreamPlayback, CFStreamVideoDoc, CreateUploadResult } from '../types.js'

/** Minimal typed client for the plugin's REST endpoints, used by the admin components. */
export class StreamApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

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
      throw new StreamApiError(message, res.status)
    }
    return json as T
  }

  return {
    captions: (id: number | string) => call<{ captions: NonNullable<CFStreamVideoDoc['captions']> }>(`/${id}/captions`),
    createDownload: (id: number | string, type: 'audio' | 'default') =>
      call<{ downloads: unknown }>(`/${id}/downloads`, { body: JSON.stringify({ type }), method: 'POST' }),
    createUpload: (body: { filename: string; id?: number | string; size: number; title?: string }) =>
      call<CreateUploadResult>('/upload', { body: JSON.stringify(body), method: 'POST' }),
    deleteCaption: (id: number | string, language: string) =>
      call<{ captions: unknown[] }>(`/${id}/captions/${encodeURIComponent(language)}`, { method: 'DELETE' }),
    deleteDownload: (id: number | string, type: 'audio' | 'default') =>
      call<{ downloads: unknown }>(`/${id}/downloads/${type}`, { method: 'DELETE' }),
    downloads: (id: number | string) =>
      call<{ downloads: { audio?: { percentComplete?: number; status: string }; default?: { percentComplete?: number; status: string; url?: string } } }>(
        `/${id}/downloads`,
      ),
    generateCaption: (id: number | string, language: string) =>
      call<{ captions: unknown[] }>(`/${id}/captions/${encodeURIComponent(language)}/generate`, { method: 'POST' }),
    importFromUrl: (url: string, title?: string) =>
      call<{ doc: CFStreamVideoDoc }>('/import', { body: JSON.stringify({ title, url }), method: 'POST' }),
    playback: (id: number | string) => call<CFStreamPlayback>(`/${id}/playback`),
    sync: (id: number | string) => call<{ doc: CFStreamVideoDoc }>(`/${id}/sync`, { method: 'POST' }),
    uploadCaption: (id: number | string, language: string, file: File) => {
      const form = new FormData()
      form.append('file', file, file.name)
      return call<{ captions: unknown[] }>(`/${id}/captions/${encodeURIComponent(language)}`, { body: form, method: 'PUT' })
    },
  }
}

export type PluginApi = ReturnType<typeof createPluginApi>
