import type { Endpoint, PayloadHandler, PayloadRequest } from 'payload'

import type { DownloadType } from '../core/provider.js'
import type { StatsGranularity, StatsRangeName } from '../core/stats.js'
import type { VideoService } from '../service.js'
import type { VideoDoc } from '../types.js'

import { isProviderError } from '../core/errors.js'
import { STATS_RANGES } from '../core/stats.js'
import { hasCollectionAccess, resolveCollectionAccess } from '../utils/access.js'
import { errorResponse, jsonResponse, readJsonBody, readRawBody, routeParam, searchParam } from '../utils/request.js'

const PKG = 'payload-video-streaming'

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

const LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/** Wraps a handler with consistent error → HTTP mapping. */
const handle =
  (fn: (req: PayloadRequest) => Promise<Response>): PayloadHandler =>
  async (req) => {
    try {
      return await fn(req)
    } catch (err) {
      if (err instanceof HttpError) {
        return errorResponse(err.status, err.message)
      }
      if (isProviderError(err)) {
        req.payload.logger.error({ err, msg: `[${PKG}] ${err.provider} API error` })
        const status = err.status === 404 ? 404 : err.status === 429 ? 429 : 502
        return errorResponse(status, err.message, { provider: err.provider, providerErrors: err.details })
      }
      if (err instanceof SyntaxError) {
        return errorResponse(400, 'Invalid JSON body')
      }
      const status = (err as { status?: number }).status
      if (typeof status === 'number' && status >= 400 && status < 600) {
        return errorResponse(status, (err as Error).message)
      }
      req.payload.logger.error({ err, msg: `[${PKG}] endpoint error` })
      return errorResponse(500, 'Something went wrong')
    }
  }

const requireId = (req: PayloadRequest): string => {
  const id = routeParam(req, 'id')
  if (!id) {
    throw new HttpError(400, 'Missing id')
  }
  return id
}

const loadDoc = async (service: VideoService, req: PayloadRequest, id: string): Promise<VideoDoc> => {
  try {
    return await service.findDoc(id, req)
  } catch {
    throw new HttpError(404, 'Video not found')
  }
}

const requireUploaded = (doc: VideoDoc): void => {
  if (!doc.assetId) {
    throw new HttpError(409, 'This document has no video yet')
  }
}

/**
 * Loads a document and checks that the request may perform `operation` on it, plus an optional
 * plugin-level access function. Returns 404 for unreadable docs to avoid leaking existence.
 */
const authorize = async (
  service: VideoService,
  req: PayloadRequest,
  operation: 'read' | 'update',
  extra?: 'manage' | 'playback' | 'stats' | 'upload',
): Promise<VideoDoc> => {
  const id = requireId(req)
  const slug = service.collectionSlug
  if (!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'read', req }))) {
    throw new HttpError(404, 'Video not found')
  }
  const doc = await loadDoc(service, req, id)
  if (operation === 'update' && !(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'update', req }))) {
    throw new HttpError(403, 'You are not allowed to perform this action.')
  }
  if (extra && !(await service.checkExtraAccess(service.options.access[extra], req, doc))) {
    throw new HttpError(403, 'You are not allowed to perform this action.')
  }
  return doc
}

const parseBoolean = (value: unknown): boolean | undefined =>
  value === undefined || value === null ? undefined : value === true || value === 'true'

const optionalString = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** An upload's `watermark`: an id, `null` (none) or undefined (the default). */
const watermarkChoice = (value: unknown): null | number | string | undefined => {
  if (value === undefined || value === null) {
    return value
  }
  if ((typeof value !== 'string' && typeof value !== 'number') || value === '') {
    throw new HttpError(400, '`watermark` must be a watermark id, or null for none')
  }
  return value
}

/** The browser origin of a request, for providers that lock upload URLs to it. */
const requestOrigin = (req: PayloadRequest): string | undefined => req.headers.get('origin') || undefined

export const buildEndpoints = (service: VideoService): Endpoint[] => {
  const slug = service.collectionSlug

  /**
   * A document as the caller may see it: re-read with their access, so field-level read access applies
   * (the plugin's own writes bypass access). Callers who can't read it get its id and status only.
   */
  const visibleDoc = async (doc: VideoDoc, req: PayloadRequest): Promise<Partial<VideoDoc>> => {
    try {
      return await service.findDoc(doc.id, req, false)
    } catch {
      return { id: doc.id, status: doc.status }
    }
  }

  /** The provider of a document; 501 when the document's provider lacks `feature`. */
  const requireFeature = (doc: VideoDoc, feature: string, supported: (p: ReturnType<VideoService['providerFor']>) => boolean) => {
    const provider = service.providerFor(doc)
    service.providers.require(provider, feature, supported(provider))
    return provider
  }

  const createUpload: Endpoint = {
    handler: handle(async (req) => {
      const body = await readJsonBody<{
        filename: string
        id: number | string
        maxDurationSeconds: number
        provider: string
        signedPlayback: boolean
        size: number
        title: string
        type: string
        watermark: null | number | string
      }>(req)
      const size = Number(body.size)
      if (!Number.isFinite(size) || size <= 0) {
        throw new HttpError(400, '`size` (file size in bytes) is required')
      }
      if (body.provider !== undefined && (typeof body.provider !== 'string' || !service.providers.has(body.provider))) {
        throw new HttpError(400, `Unknown provider "${String(body.provider)}"`)
      }
      let replacing: undefined | VideoDoc
      if (body.id !== undefined && body.id !== null && body.id !== '') {
        const id = String(body.id)
        if (!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'update', req }))) {
          throw new HttpError(403, 'You are not allowed to perform this action.')
        }
        replacing = await loadDoc(service, req, id)
        if (!(await service.checkExtraAccess(service.options.access.upload, req, replacing))) {
          throw new HttpError(403, 'You are not allowed to perform this action.')
        }
      } else {
        if (!(await hasCollectionAccess({ collectionSlug: slug, operation: 'create', req }))) {
          throw new HttpError(403, 'You are not allowed to perform this action.')
        }
        if (!(await service.checkExtraAccess(service.options.access.upload, req))) {
          throw new HttpError(403, 'You are not allowed to perform this action.')
        }
      }
      await service.checkUploadRules({
        doc: replacing,
        filename: optionalString(body.filename),
        provider: optionalString(body.provider),
        req,
        size,
        type: optionalString(body.type),
      })
      const result = await service.createUpload({
        id: body.id === '' || body.id === null ? undefined : body.id,
        data: body.title ? { title: String(body.title) } : undefined,
        filename: optionalString(body.filename),
        maxDurationSeconds: body.maxDurationSeconds ? Number(body.maxDurationSeconds) : undefined,
        origin: requestOrigin(req),
        provider: optionalString(body.provider),
        req,
        signedPlayback: parseBoolean(body.signedPlayback),
        size,
        watermark: watermarkChoice(body.watermark),
      })
      return jsonResponse(result, { status: 201 })
    }),
    method: 'post',
    path: '/upload',
  }

  const importFromUrl: Endpoint = {
    handler: handle(async (req) => {
      const body = await readJsonBody<{ provider: string; signedPlayback: boolean; title: string; url: string; watermark: null | number | string }>(req)
      if (!body.url || typeof body.url !== 'string') {
        throw new HttpError(400, '`url` is required')
      }
      if (body.provider !== undefined && (typeof body.provider !== 'string' || !service.providers.has(body.provider))) {
        throw new HttpError(400, `Unknown provider "${String(body.provider)}"`)
      }
      if (!(await hasCollectionAccess({ collectionSlug: slug, operation: 'create', req }))) {
        throw new HttpError(403, 'You are not allowed to perform this action.')
      }
      if (!(await service.checkExtraAccess(service.options.access.upload, req))) {
        throw new HttpError(403, 'You are not allowed to perform this action.')
      }
      let parsedUrl: URL
      try {
        parsedUrl = new URL(body.url)
      } catch {
        throw new HttpError(400, '`url` must be a valid absolute URL')
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        throw new HttpError(400, '`url` must use http or https')
      }
      await service.checkUploadRules({ provider: optionalString(body.provider), req, url: body.url })
      const doc = await service.importFromUrl({
        data: body.title ? { title: String(body.title) } : undefined,
        provider: optionalString(body.provider),
        req,
        signedPlayback: parseBoolean(body.signedPlayback),
        url: body.url,
        watermark: watermarkChoice(body.watermark),
      })
      return jsonResponse({ doc: await visibleDoc(doc, req) }, { status: 201 })
    }),
    method: 'post',
    path: '/import',
  }

  /** The watermarks uploaders may choose, for anyone who may create or update videos. */
  const watermarks: Endpoint = {
    handler: handle(async (req) => {
      const create = await resolveCollectionAccess({ collectionSlug: slug, operation: 'create', req })
      if (create === false && (await resolveCollectionAccess({ collectionSlug: slug, operation: 'update', req })) === false) {
        throw new HttpError(403, 'You are not allowed to perform this action.')
      }
      return jsonResponse(await service.listWatermarks(req), { headers: { 'Cache-Control': 'private, no-store' } })
    }),
    method: 'get',
    path: '/watermarks/options',
  }

  const syncPending: Endpoint = {
    handler: handle(async (req) => {
      // Only documents the caller may update (owner-style where constraints are respected).
      const access = await resolveCollectionAccess({ collectionSlug: slug, operation: 'update', req })
      if (access === false) {
        throw new HttpError(403, 'You are not allowed to perform this action.')
      }
      const limitParam = Number(searchParam(req, 'limit') ?? 50)
      const limit = Number.isInteger(limitParam) && limitParam > 0 ? Math.min(limitParam, 500) : 50
      return jsonResponse(await service.syncPending({ limit, req, where: access === true ? undefined : access }))
    }),
    method: 'post',
    path: '/sync-pending',
  }

  const webhook: Endpoint = {
    // Providers authenticate with a signature, not a Payload session.
    ...({ disableAuth: true } as Partial<Endpoint>),
    handler: handle(async (req) => {
      const providerId = routeParam(req, 'provider') ?? ''
      const rawBody = await readRawBody(req)
      const { matched } = await service.handleWebhook(providerId, { headers: req.headers, rawBody }, req)
      return jsonResponse({ matched, ok: true })
    }),
    method: 'post',
    path: '/webhook/:provider',
  }

  /** Webhook setup and health per provider, for the admin and monitoring. Unrestricted `update` access only. */
  const webhookStatus: Endpoint = {
    handler: handle(async (req) => {
      const access = await resolveCollectionAccess({ collectionSlug: slug, operation: 'update', req })
      if (access !== true) {
        throw new HttpError(403, 'You are not allowed to perform this action.')
      }
      return jsonResponse({ providers: await service.webhookStatus(req) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }),
    method: 'get',
    path: '/webhooks/status',
  }

  /** Generated storyboards (WebVTT thumbnail tracks). Authenticated by their signature, like the video URLs. */
  const storyboard: Endpoint = {
    ...({ disableAuth: true } as Partial<Endpoint>),
    handler: handle(async (req) => {
      const file = routeParam(req, 'file') ?? ''
      const text = await service.readStoryboard(
        { expires: searchParam(req, 'expires'), id: decodeURIComponent(file.replace(/\.vtt$/, '')), sig: searchParam(req, 'sig') },
        req,
      )
      if (text === null) {
        throw new HttpError(404, 'Not found')
      }
      return new Response(text, { headers: { 'Cache-Control': 'private, max-age=300', 'Content-Type': 'text/vtt; charset=utf-8' } })
    }),
    method: 'get',
    path: '/storyboard/:file',
  }

  /** The generated thumbnails editors can choose as a poster (Bunny). */
  const posterChoices: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'read')
      return jsonResponse({ choices: service.posterChoices(doc) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }),
    method: 'get',
    path: '/:id/poster-choices',
  }

  /** Caption files published for providers that fetch them by URL (Mux). Authenticated by its signature. */
  const captionSource: Endpoint = {
    ...({ disableAuth: true } as Partial<Endpoint>),
    handler: handle(async (req) => {
      const file = routeParam(req, 'file') ?? ''
      const text = await service.readCaptionSource(
        { expires: searchParam(req, 'expires'), id: file.replace(/\.vtt$/, ''), sig: searchParam(req, 'sig') },
        req,
      )
      if (text === null) {
        throw new HttpError(404, 'Not found')
      }
      return new Response(text, { headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'text/vtt; charset=utf-8' } })
    }),
    method: 'get',
    path: '/caption-source/:file',
  }

  const playback: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'read', 'playback')
      requireUploaded(doc)
      const expiresInParam = searchParam(req, 'expiresIn')
      const expiresIn = expiresInParam ? Number(expiresInParam) : undefined
      if (expiresIn !== undefined && !(expiresIn > 0)) {
        throw new HttpError(400, '`expiresIn` must be a positive number of seconds')
      }
      const result = await service.getPlayback(doc, {
        downloadable: parseBoolean(searchParam(req, 'downloadable')),
        expiresIn,
        req,
      })
      return jsonResponse(result, { headers: { 'Cache-Control': 'private, no-store' } })
    }),
    method: 'get',
    path: '/:id/playback',
  }

  const statsOptions = (req: PayloadRequest) => {
    const range = searchParam(req, 'range')
    const granularity = searchParam(req, 'granularity')
    if (range && !(range in STATS_RANGES)) {
      throw new HttpError(400, `\`range\` must be one of ${Object.keys(STATS_RANGES).join(', ')}`)
    }
    if (granularity && granularity !== 'day' && granularity !== 'hour') {
      throw new HttpError(400, '`granularity` must be `day` or `hour`')
    }
    return {
      from: searchParam(req, 'from') || undefined,
      granularity: (granularity || undefined) as StatsGranularity | undefined,
      range: (range || undefined) as StatsRangeName | undefined,
      refresh: parseBoolean(searchParam(req, 'refresh')),
      to: searchParam(req, 'to') || undefined,
    }
  }
  const noStore = { headers: { 'Cache-Control': 'private, no-store' } }

  /** One video's viewing stats. Needs `access.stats`, or else update access to the video. */
  const videoStats: Endpoint = {
    handler: handle(async (req) => {
      const custom = service.options.access.stats
      const doc = await authorize(service, req, custom ? 'read' : 'update', custom ? 'stats' : undefined)
      requireUploaded(doc)
      return jsonResponse(await service.stats(doc, statsOptions(req), req), noStore)
    }),
    method: 'get',
    path: '/:id/stats',
  }

  /** A provider's library-wide stats (`?provider=`). Needs `access.stats`, or else unrestricted update access. */
  const libraryStats: Endpoint = {
    handler: handle(async (req) => {
      const custom = service.options.access.stats
      const allowed = custom
        ? await service.checkExtraAccess(custom, req)
        : (await resolveCollectionAccess({ collectionSlug: slug, operation: 'update', req })) === true
      if (!allowed) {
        throw new HttpError(req.user ? 403 : 401, 'You are not allowed to perform this action.')
      }
      return jsonResponse(await service.libraryStats({ ...statsOptions(req), provider: searchParam(req, 'provider') || undefined }, req), noStore)
    }),
    method: 'get',
    path: '/stats/library',
  }

  const sync: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      if (!doc.assetId && !doc.uploadId) {
        return jsonResponse({ doc: await visibleDoc(doc, req) })
      }
      const updated = await service.sync(doc.id, req)
      return jsonResponse({ doc: await visibleDoc(updated, req) })
    }),
    method: 'post',
    path: '/:id/sync',
  }

  const listCaptions: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'read')
      requireUploaded(doc)
      requireFeature(doc, 'captions', (p) => Boolean(p.captions))
      const captions = await service.syncCaptions(doc, req)
      return jsonResponse({ captions })
    }),
    method: 'get',
    path: '/:id/captions',
  }

  const languageParam = (req: PayloadRequest): string => {
    const language = routeParam(req, 'language')
    if (!language || !LANGUAGE_RE.test(language)) {
      throw new HttpError(400, 'Invalid language tag')
    }
    return language
  }

  const uploadCaption: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      requireFeature(doc, 'uploading caption files', (p) => Boolean(p.captions?.upload))
      const language = languageParam(req)
      let vtt: Blob | string | undefined
      const contentType = req.headers.get('content-type') ?? ''
      if (contentType.includes('multipart/form-data')) {
        const formData = await (req as unknown as Request).formData()
        const file = formData.get('file')
        if (file && typeof file !== 'string') {
          vtt = file
        }
      } else {
        vtt = await readRawBody(req)
      }
      const size = typeof vtt === 'string' ? vtt.length : (vtt?.size ?? 0)
      if (!vtt || size === 0) {
        throw new HttpError(400, 'A WebVTT file is required')
      }
      if (size > 10 * 1024 * 1024) {
        throw new HttpError(413, 'Caption files must be smaller than 10MB')
      }
      const head = typeof vtt === 'string' ? vtt : await vtt.slice(0, 16).text()
      if (!head.replace(/^﻿/, '').startsWith('WEBVTT')) {
        throw new HttpError(400, 'Captions must be a WebVTT (.vtt) file')
      }
      return jsonResponse(await service.uploadCaption(doc, language, vtt, req))
    }),
    method: 'put',
    path: '/:id/captions/:language',
  }

  const generateCaption: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      requireFeature(doc, 'generating captions', (p) => Boolean(p.captions?.generate))
      const language = languageParam(req)
      return jsonResponse(await service.generateCaption(doc, language, req))
    }),
    method: 'post',
    path: '/:id/captions/:language/generate',
  }

  const deleteCaption: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      requireFeature(doc, 'captions', (p) => Boolean(p.captions))
      const language = languageParam(req)
      const captions = await service.deleteCaption(doc, language, req)
      return jsonResponse({ captions })
    }),
    method: 'delete',
    path: '/:id/captions/:language',
  }

  /** Audio track endpoints: `read` lists, changes need update access and `access.manage`, like captions. */
  const audioEndpoint = (method: Endpoint['method'], path: string, fn: (doc: VideoDoc, req: PayloadRequest) => Promise<Response>): Endpoint => ({
    handler: handle(async (req) => {
      const doc = await authorize(service, req, method === 'get' ? 'read' : 'update', method === 'get' ? undefined : 'manage')
      requireUploaded(doc)
      requireFeature(doc, 'audio tracks', (p) => service.audioTracksEnabled(p))
      return fn(doc, req)
    }),
    method,
    path: `/:id/audio-tracks${path}`,
  })
  const trackId = (req: PayloadRequest): string => {
    const value = routeParam(req, 'trackId')
    if (!value || !/^[\w-]{1,128}$/.test(value)) {
      throw new HttpError(400, 'Invalid audio track id')
    }
    return value
  }
  const audioEndpoints = [
    audioEndpoint('get', '', async (doc, req) => jsonResponse({ audioTracks: await service.syncAudioTracks(doc, req) })),
    audioEndpoint('post', '', async (doc, req) => {
      const { label, language, source, url } = await readJsonBody<Record<string, unknown>>(req)
      if (typeof label !== 'string') {
        throw new HttpError(400, '`label` is required')
      }
      if (language !== undefined && (typeof language !== 'string' || !LANGUAGE_RE.test(language))) {
        throw new HttpError(400, 'Invalid language tag')
      }
      const file = typeof source === 'number' || typeof source === 'string' ? source : undefined
      return jsonResponse(await service.addAudioTrack(doc, { label, language, source: file, url: optionalString(url) }, req), { status: 201 })
    }),
    audioEndpoint('patch', '/:trackId', async (doc, req) => {
      const body = await readJsonBody<{ default: unknown; label: unknown }>(req)
      if ((body.label !== undefined && typeof body.label !== 'string') || (body.default !== undefined && typeof body.default !== 'boolean')) {
        throw new HttpError(400, '`label` must be a string and `default` true')
      }
      return jsonResponse(await service.updateAudioTrack(doc, trackId(req), body as { default?: true; label?: string }, req))
    }),
    audioEndpoint('delete', '/:trackId', async (doc, req) => jsonResponse({ audioTracks: await service.deleteAudioTrack(doc, trackId(req), req) })),
  ]

  const downloadType = (value: unknown): DownloadType => {
    if (value === undefined || value === null || value === '' || value === 'default' || value === 'mp4') {
      return 'default'
    }
    if (value === 'audio') {
      return 'audio'
    }
    throw new HttpError(400, 'Download type must be "default" or "audio"')
  }

  const getDownloads: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'read')
      requireUploaded(doc)
      requireFeature(doc, 'managing downloads', (p) => Boolean(p.downloads))
      const downloads = await service.syncDownloads(doc, req)
      return jsonResponse({ downloads })
    }),
    method: 'get',
    path: '/:id/downloads',
  }

  const createDownload: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      const provider = requireFeature(doc, 'managing downloads', (p) => Boolean(p.downloads))
      const body = await readJsonBody<{ type: string }>(req)
      const type = downloadType(body.type)
      const caps = provider.capabilities.downloads
      service.providers.require(provider, `${type} downloads`, caps !== false && caps.types.includes(type))
      const downloads = await service.createDownload(doc, type, req)
      return jsonResponse({ downloads }, { status: 201 })
    }),
    method: 'post',
    path: '/:id/downloads',
  }

  const deleteDownload: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      requireFeature(doc, 'managing downloads', (p) => Boolean(p.downloads))
      const downloads = await service.deleteDownload(doc, downloadType(routeParam(req, 'type')), req)
      return jsonResponse({ downloads })
    }),
    method: 'delete',
    path: '/:id/downloads/:type',
  }

  // Extra endpoints contributed by providers, e.g. /providers/cloudflare/…
  const providerEndpoints: Endpoint[] = service.providers.all.flatMap((provider) =>
    (provider.endpoints ?? []).map(
      (endpoint): Endpoint => ({
        handler: handle(async (req) => {
          const operation = endpoint.access ?? 'update'
          if (operation !== 'public' && !(await hasCollectionAccess({ collectionSlug: slug, operation, req }))) {
            throw new HttpError(req.user ? 403 : 401, 'You are not allowed to perform this action.')
          }
          return endpoint.handler(req)
        }),
        method: endpoint.method,
        path: `/providers/${provider.id}${endpoint.path.startsWith('/') ? '' : '/'}${endpoint.path}`,
      }),
    ),
  )

  return [
    createUpload,
    importFromUrl,
    ...(service.options.watermarks ? [watermarks] : []),
    syncPending,
    webhook,
    webhookStatus,
    ...(service.options.stats.enabled ? [libraryStats] : []),
    storyboard,
    captionSource,
    ...providerEndpoints,
    playback,
    posterChoices,
    ...(service.options.stats.enabled ? [videoStats] : []),
    sync,
    listCaptions,
    uploadCaption,
    generateCaption,
    deleteCaption,
    ...(service.options.audioTracks.enabled ? audioEndpoints : []),
    getDownloads,
    createDownload,
    deleteDownload,
  ]
}
