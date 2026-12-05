import type { PayloadRequest } from 'payload'

import { optional } from './guards.js'

/** @description Small helpers that work identically on Payload 3 and Payload 4 endpoint requests. */

export const jsonResponse = (body: unknown, init: ResponseInit = {}): Response =>
	Response.json(body, init)

export const errorResponse = (
	status: number,
	message: string,
	extra: Record<string, unknown> = {},
): Response => Response.json({ errors: [{ message }], ...extra }, { status })

/** @description `serverURL`, else the request's origin, else `''`. */
const baseUrl = (req: PayloadRequest): string => {
	// Required once sanitized, but unset on some Payload 3 configs.
	const serverURL = optional(req.payload.config.serverURL)
	if (serverURL !== undefined && serverURL !== '') {
		return serverURL
	}
	return req.url !== undefined && req.url !== '' ? new URL(req.url).origin : ''
}

/**
 * @description A URL made absolute with `serverURL` (or the request's origin); `null` when neither
 * is an http(s) address.
 */
export const absoluteUrl = (url: string, req: PayloadRequest): null | string => {
	if (/^https?:\/\//u.test(url)) {
		return url
	}
	const base = baseUrl(req)
	return /^https?:\/\//u.test(base)
		? `${base.replace(/\/+$/u, '')}${url.startsWith('/') ? '' : '/'}${url}`
		: null
}

/** @description Reads the raw request body as text (needed for webhook signature verification). */
export const readRawBody = async (req: PayloadRequest): Promise<string> => {
	if (typeof req.text === 'function') {
		return req.text()
	}
	return ''
}

/**
 * @description Reads and parses a JSON body, returning `{}` for empty bodies. Throws on invalid
 * JSON.
 */
export const readJsonBody = async <T extends Record<string, unknown>>(
	req: PayloadRequest,
): Promise<Partial<T>> => {
	const preParsed: unknown = req.data
	if (typeof preParsed === 'object' && preParsed !== null) {
		return preParsed
	}
	const text = await readRawBody(req)
	if (text.trim() === '') {
		return {}
	}
	const parsed: unknown = JSON.parse(text)
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		throw new SyntaxError('Expected a JSON object')
	}
	return parsed
}

export const routeParam = (req: PayloadRequest, name: string): string | undefined => {
	const value = req.routeParams?.[name]
	return typeof value === 'string' && value ? decodeURIComponent(value) : undefined
}

export const searchParam = (req: PayloadRequest, name: string): string | undefined => {
	// Typed as always present, but not every Payload version / request source sets it.
	const searchParams = optional(req.searchParams)
	const fromSearchParams = searchParams?.get(name) ?? ''
	if (fromSearchParams !== '') {
		return fromSearchParams
	}
	if (req.url !== undefined && req.url !== '') {
		try {
			return new URL(req.url, 'http://localhost').searchParams.get(name) ?? undefined
		} catch {
			return undefined
		}
	}
	return undefined
}
