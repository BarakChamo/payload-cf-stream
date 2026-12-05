'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { createPluginApi } from '../components/api.js'
import type { VideoStatus } from '../core/status.js'
import type { VideoDoc } from '../types.js'

export interface UseVideoStatusOptions {
	/** @description REST API base. Default `/api`. */
	apiRoute?: string
	/** @description Default `videos`. */
	collectionSlug?: string
	/** @description Polling interval in ms. Default 3000. */
	intervalMs?: number
	/**
	 * @description Ask the provider on every poll (`POST /:id/sync`) instead of reading the document.
	 * Use it when no webhook or sync-pending task updates videos; the user needs update access to the
	 * video. Default false.
	 */
	sync?: boolean
}

export interface UseVideoStatusResult {
	doc: null | VideoDoc
	/** @description The last request's error, e.g. when the video can't be read. Polling continues. */
	error: null | string
	status: null | VideoStatus
}

/**
 * @description Follows a video until it's `ready` or `error`, e.g. after a member uploaded it, by polling the
 * plugin's REST API with the user's session. Stops polling once settled or when `id` is null.
 */
export const useVideoStatus = (
	id: null | number | string | undefined,
	options: UseVideoStatusOptions = {},
): UseVideoStatusResult => {
	const { apiRoute = '/api', collectionSlug = 'videos', intervalMs = 3000, sync = false } = options
	const api = useMemo(() => createPluginApi(apiRoute, collectionSlug), [apiRoute, collectionSlug])
	const [state, setState] = useState<UseVideoStatusResult>({ doc: null, error: null, status: null })
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

	useEffect(() => {
		setState({ doc: null, error: null, status: null })
		if (id === null || id === undefined || id === '') {
			return
		}
		let stopped = false
		const poll = async () => {
			try {
				const doc = sync ? (await api.sync(id)).doc : await api.get(id)
				if (stopped) {
					return
				}
				setState({ doc, error: null, status: doc.status ?? null })
				if (doc.status === 'ready' || doc.status === 'error') {
					return
				}
			} catch (error) {
				if (stopped) {
					return
				}
				setState((prev) => ({ ...prev, error: (error as Error).message }))
			}
			timer.current = setTimeout(() => void poll(), intervalMs)
		}
		void poll()
		return () => {
			stopped = true
			clearTimeout(timer.current)
		}
	}, [api, id, intervalMs, sync])

	return state
}
