'use client'

import { useEffect, useRef, useState } from 'react'

import type { StatsRangeName, VideoStatsResult } from '../core/stats.js'
import type { PluginApi } from './api.js'
import { errorMessage } from './errorMessage.js'
import { isRecord } from './guards.js'

/** @description Not allowed to read stats, or stats are off for this provider: no panel. */
const HIDING_STATUSES = new Set([401, 403, 404, 501])

/**
 * @description A video's stats for `range`, read while `open` (providers rate-limit analytics).
 * The last stats stay shown while another range loads; `reload` asks the provider again.
 */
export const useVideoStats = ({
	api,
	id,
	open,
	range,
}: {
	api: PluginApi
	id: number | string
	open: boolean
	range: StatsRangeName
}) => {
	const [stats, setStats] = useState<null | VideoStatsResult>(null)
	const [hidden, setHidden] = useState(false)
	// Bumped for each read the user asks for (opening the panel, refreshing).
	const [generation, setGeneration] = useState(0)
	// The read that finished last, and its error.
	const [settled, setSettled] = useState<null | { error: null | string; key: string }>(null)
	const refreshNext = useRef(false)
	const key = `${String(id)}|${range}|${generation}`

	useEffect(() => {
		const refresh = refreshNext.current
		refreshNext.current = false
		if (!open) {
			return
		}
		api.stats(id, { range, refresh }).then(
			(result) => {
				setStats(result)
				setSettled({ error: null, key })
			},
			(error_: unknown) => {
				const status = isRecord(error_) ? error_.status : undefined
				if (typeof status === 'number' && HIDING_STATUSES.has(status)) {
					setHidden(true)
					setSettled({ error: null, key })
				} else {
					setSettled({ error: errorMessage(error_), key })
				}
			},
		)
	}, [api, id, key, open, range])

	return {
		error: settled?.key === key ? settled.error : null,
		hidden,
		/** @description Reads again (after the panel was closed). */
		reopen: () => {
			setGeneration((g) => g + 1)
		},
		/** @description Asks the provider again instead of the server's cache. */
		reload: () => {
			refreshNext.current = true
			setGeneration((g) => g + 1)
		},
		loading: open && !hidden && settled?.key !== key,
		stats,
	}
}
