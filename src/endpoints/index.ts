import type { Endpoint, PayloadHandler, PayloadRequest } from 'payload'

import type { StreamDownloadType } from '../cloudflare/types.js'
import type { CFStreamService } from '../service.js'
import type { CFStreamVideoDoc } from '../types.js'

import { CloudflareStreamError } from '../cloudflare/client.js'
import { WEBHOOK_SIGNATURE_HEADER, verifyWebhookSignature } from '../cloudflare/webhook.js'
import { hasCollectionAccess, resolveCollectionAccess } from '../utils/access.js'
import { errorResponse, jsonResponse, readJsonBody, readRawBody, routeParam, searchParam } from '../utils/request.js'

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
      if (err instanceof CloudflareStreamError) {
        req.payload.logger.error({ err, msg: '[payload-cf-stream] Cloudflare API error' })
        const status = err.status === 404 ? 404 : err.status === 429 ? 429 : 502
        return errorResponse(status, err.message, { cloudflareErrors: err.errors })
      }
      if (err instanceof SyntaxError) {
        return errorResponse(400, 'Invalid JSON body')
      }
      const status = (err as { status?: number }).status
      if (typeof status === 'number' && status >= 400 && status < 600) {
        return errorResponse(status, (err as Error).message)
      }
      req.payload.logger.error({ err, msg: '[payload-cf-stream] endpoint error' })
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

const loadDoc = async (service: CFStreamService, req: PayloadRequest, id: string): Promise<CFStreamVideoDoc> => {
  try {
    return await service.findDoc(id, req)
  } catch {
    throw new HttpError(404, 'Video not found')
  }
}

const requireUploaded = (doc: CFStreamVideoDoc): void => {
  if (!doc.streamUID) {
    throw new HttpError(409, 'This document has no Cloudflare Stream video yet')
  }
}

/**
 * Loads a document and checks that the request may perform `operation` on it, plus an optional
 * plugin-level access function. Returns 404 for unreadable docs to avoid leaking existence.
 */
const authorize = async (
  service: CFStreamService,
  req: PayloadRequest,
  operation: 'read' | 'update',
  extra?: 'manage' | 'playback' | 'upload',
): Promise<CFStreamVideoDoc> => {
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

export const buildEndpoints = (service: CFStreamService): Endpoint[] => {
  const slug = service.collectionSlug

  const createUpload: Endpoint = {
    handler: handle(async (req) => {
      const body = await readJsonBody<{
        filename: string
        id: number | string
        maxDurationSeconds: number
        requireSignedURLs: boolean
        size: number
        title: string
      }>(req)
      const size = Number(body.size)
      if (!Number.isFinite(size) || size <= 0) {
        throw new HttpError(400, '`size` (file size in bytes) is required')
      }
      if (body.id !== undefined && body.id !== null && body.id !== '') {
        const id = String(body.id)
        if (!(await hasCollectionAccess({ id, collectionSlug: slug, operation: 'update', req }))) {
          throw new HttpError(403, 'You are not allowed to perform this action.')
        }
        const doc = await loadDoc(service, req, id)
        if (!(await service.checkExtraAccess(service.options.access.upload, req, doc))) {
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
      const result = await service.createUpload({
        id: body.id === '' || body.id === null ? undefined : body.id,
        data: body.title ? { title: String(body.title) } : undefined,
        filename: typeof body.filename === 'string' ? body.filename : undefined,
        maxDurationSeconds: body.maxDurationSeconds ? Number(body.maxDurationSeconds) : undefined,
        req,
        requireSignedURLs: parseBoolean(body.requireSignedURLs),
        size,
      })
      return jsonResponse(result, { status: 201 })
    }),
    method: 'post',
    path: '/upload',
  }

  const importFromUrl: Endpoint = {
    handler: handle(async (req) => {
      const body = await readJsonBody<{ requireSignedURLs: boolean; title: string; url: string }>(req)
      if (!body.url || typeof body.url !== 'string') {
        throw new HttpError(400, '`url` is required')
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
      const doc = await service.importFromUrl({
        data: body.title ? { title: String(body.title) } : undefined,
        req,
        requireSignedURLs: parseBoolean(body.requireSignedURLs),
        url: body.url,
      })
      return jsonResponse({ doc }, { status: 201 })
    }),
    method: 'post',
    path: '/import',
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
    // Cloudflare authenticates with an HMAC signature, not a Payload session.
    ...({ disableAuth: true } as Partial<Endpoint>),
    handler: handle(async (req) => {
      const secret = service.options.webhook.secret
      if (!secret) {
        throw new HttpError(404, 'Webhook endpoint is not configured')
      }
      const rawBody = await readRawBody(req)
      const verification = verifyWebhookSignature({
        header: req.headers.get(WEBHOOK_SIGNATURE_HEADER),
        rawBody,
        secret,
        toleranceSeconds: service.options.webhook.toleranceSeconds,
      })
      if (!verification.ok) {
        req.payload.logger.warn(`[payload-cf-stream] rejected webhook: ${verification.reason}`)
        throw new HttpError(401, 'Invalid webhook signature')
      }
      let payload: unknown
      try {
        payload = JSON.parse(rawBody)
      } catch {
        throw new HttpError(400, 'Invalid JSON body')
      }
      const video = payload as { uid?: unknown }
      if (!video || typeof video.uid !== 'string') {
        throw new HttpError(400, 'Webhook payload has no uid')
      }
      const doc = await service.applyVideo(payload as never, req)
      return jsonResponse({ matched: Boolean(doc), ok: true })
    }),
    method: 'post',
    path: '/webhook',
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
      })
      return jsonResponse(result, { headers: { 'Cache-Control': 'private, no-store' } })
    }),
    method: 'get',
    path: '/:id/playback',
  }

  const sync: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      if (!doc.streamUID) {
        return jsonResponse({ doc })
      }
      const updated = await service.sync(doc.id, req)
      return jsonResponse({ doc: updated })
    }),
    method: 'post',
    path: '/:id/sync',
  }

  const listCaptions: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'read')
      requireUploaded(doc)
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
      const caption = await service.client.uploadCaption(doc.streamUID!, language, vtt)
      const captions = await service.syncCaptions(doc, req)
      return jsonResponse({ caption, captions })
    }),
    method: 'put',
    path: '/:id/captions/:language',
  }

  const generateCaption: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      const language = languageParam(req)
      const caption = await service.client.generateCaption(doc.streamUID!, language)
      const captions = await service.syncCaptions(doc, req)
      return jsonResponse({ caption, captions })
    }),
    method: 'post',
    path: '/:id/captions/:language/generate',
  }

  const deleteCaption: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      const language = languageParam(req)
      await service.client.deleteCaption(doc.streamUID!, language)
      const captions = await service.syncCaptions(doc, req)
      return jsonResponse({ captions })
    }),
    method: 'delete',
    path: '/:id/captions/:language',
  }

  const downloadType = (value: unknown): StreamDownloadType => {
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
      const body = await readJsonBody<{ type: string }>(req)
      const downloads = await service.createDownload(doc, downloadType(body.type), req)
      return jsonResponse({ downloads }, { status: 201 })
    }),
    method: 'post',
    path: '/:id/downloads',
  }

  const deleteDownload: Endpoint = {
    handler: handle(async (req) => {
      const doc = await authorize(service, req, 'update', 'manage')
      requireUploaded(doc)
      const downloads = await service.deleteDownload(doc, downloadType(routeParam(req, 'type')), req)
      return jsonResponse({ downloads })
    }),
    method: 'delete',
    path: '/:id/downloads/:type',
  }

  return [
    createUpload,
    importFromUrl,
    syncPending,
    webhook,
    playback,
    sync,
    listCaptions,
    uploadCaption,
    generateCaption,
    deleteCaption,
    getDownloads,
    createDownload,
    deleteDownload,
  ]
}
