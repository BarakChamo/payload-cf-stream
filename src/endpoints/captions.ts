import type { Endpoint, PayloadRequest } from 'payload'

import type { VideoService } from '../service.js'
import { jsonResponse, readRawBody } from '../utils/request.js'
import {
	authorize,
	handle,
	HttpError,
	languageParam,
	requireFeature,
	requireUploaded,
} from './shared.js'

const MAX_CAPTION_BYTES = 10 * 1024 * 1024

/** @description The caption file of a request: a multipart `file` field, or the raw body. */
const readCaptionFile = async (req: PayloadRequest): Promise<Blob | string | undefined> => {
	const contentType = req.headers.get('content-type') ?? ''
	if (!contentType.includes('multipart/form-data')) {
		return readRawBody(req)
	}
	if (typeof req.formData !== 'function') {
		throw new TypeError('req.formData is not a function')
	}
	const formData = await req.formData()
	const file = formData.get('file')
	return file !== null && typeof file !== 'string' ? file : undefined
}

/** @description A validated WebVTT caption file from the request (400/413 otherwise). */
const requireCaptionFile = async (req: PayloadRequest): Promise<Blob | string> => {
	const vtt = await readCaptionFile(req)
	const size = typeof vtt === 'string' ? vtt.length : (vtt?.size ?? 0)
	if (vtt === undefined || size === 0) {
		throw new HttpError(400, 'A WebVTT file is required')
	}
	if (size > MAX_CAPTION_BYTES) {
		throw new HttpError(413, 'Caption files must be smaller than 10MB')
	}
	const head = typeof vtt === 'string' ? vtt : await vtt.slice(0, 16).text()
	if (!head.replace(/^﻿/u, '').startsWith('WEBVTT')) {
		throw new HttpError(400, 'Captions must be a WebVTT (.vtt) file')
	}
	return vtt
}

/** @description Listing, uploading, generating and deleting caption tracks. */
export const captionEndpoints = (service: VideoService): Endpoint[] => {
	const listCaptions: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'read')
			requireUploaded(doc)
			requireFeature(service, doc, 'captions', (p) => Boolean(p.captions))
			const captions = await service.syncCaptions(doc, req)
			return jsonResponse({ captions })
		}),
		method: 'get',
		path: '/:id/captions',
	}

	const uploadCaption: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'update', 'manage')
			requireUploaded(doc)
			requireFeature(
				service,
				doc,
				'uploading caption files',
				(p) => typeof p.captions?.upload === 'function',
			)
			const language = languageParam(req)
			const vtt = await requireCaptionFile(req)
			return jsonResponse(await service.uploadCaption(doc, language, vtt, req))
		}),
		method: 'put',
		path: '/:id/captions/:language',
	}

	const generateCaption: Endpoint = {
		handler: handle(async (req) => {
			const doc = await authorize(service, req, 'update', 'manage')
			requireUploaded(doc)
			requireFeature(
				service,
				doc,
				'generating captions',
				(p) => typeof p.captions?.generate === 'function',
			)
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
			requireFeature(service, doc, 'captions', (p) => Boolean(p.captions))
			const language = languageParam(req)
			const captions = await service.deleteCaption(doc, language, req)
			return jsonResponse({ captions })
		}),
		method: 'delete',
		path: '/:id/captions/:language',
	}

	return [listCaptions, uploadCaption, generateCaption, deleteCaption]
}
