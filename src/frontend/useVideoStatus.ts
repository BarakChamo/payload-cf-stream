'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { createPluginApi } from '../components/api.js'
import { errorMessage } from '../components/errorMessage.js'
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
const NOTHING_YET: UseVideoStatusResult = { doc: null, error: null, status: null }

export const useVideoStatus = (
	id: null | number | string | undefined,
	options: UseVideoStatusOptions = {},
): UseVideoStatusResult => {
	const { apiRoute = '/api', collectionSlug = 'videos', intervalMs = 3000, sync = false } = options
	const api = useMemo(() => createPluginApi(apiRoute, collectionSlug), [apiRoute, collectionSlug])
	// Results belong to the request settings they were read with; new settings start empty.
	const key = `${String(id)}|${apiRoute}|${collectionSlug}|${intervalMs}|${String(sync)}`
	const [state, setState] = useState<{ key: string; result: UseVideoStatusResult } | null>(null)
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

	useEffect(() => {
		let stopped = false
		const read = async () => {
			if (sync && id !== null && id !== undefined) {
				const { doc } = await api.sync(id)
				return doc
			}
			return id === null || id === undefined ? null : api.get(id)
		}
		const poll = async () => {
			try {
				const doc = await read()
				if (stopped || doc === null) {
					return
				}
				setState({ key, result: { doc, error: null, status: doc.status ?? null } })
				if (doc.status === 'ready' || doc.status === 'error') {
					return
				}
			} catch (error) {
				if (stopped) {
					return
				}
				setState((prev) => ({
					key,
					result: {
						...(prev?.key === key ? prev.result : NOTHING_YET),
						error: errorMessage(error),
					},
				}))
			}
			timer.current = setTimeout(() => {
				void poll()
			}, intervalMs)
		}
		if (id !== null && id !== undefined && id !== '') {
			void poll()
		}
		return () => {
			stopped = true
			clearTimeout(timer.current)
		}
	}, [api, id, intervalMs, key, sync])

	return state?.key === key ? state.result : NOTHING_YET
}
