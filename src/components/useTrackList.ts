'use client'

import { useCallback, useEffect, useState } from 'react'

import { errorMessage } from './errorMessage.js'

/**
 * @description A provider-side list (caption or audio tracks): loads it, polls while an item is
 * `processing`, and runs actions that answer with the new list. A background refresh never hides an
 * action's error.
 */
export const useTrackList = <T extends { status?: null | string }>(load: () => Promise<T[]>) => {
	const [items, setItems] = useState<null | T[]>(null)
	const [busy, setBusy] = useState(false)
	const [loadError, setLoadError] = useState<null | string>(null)
	const [actionError, setActionError] = useState<null | string>(null)

	const refresh = useCallback(
		async () =>
			load().then(
				(next) => {
					setItems(next)
					setLoadError(null)
				},
				(error: unknown) => {
					setLoadError(errorMessage(error))
				},
			),
		[load],
	)

	useEffect(() => {
		void refresh()
	}, [refresh])

	useEffect(() => {
		// Clearing an undefined timer is a no-op, so every run returns the same cleanup.
		const timer =
			items?.some((item) => item.status === 'processing') === true
				? setTimeout(() => {
						void refresh()
					}, 3000)
				: undefined
		return () => {
			clearTimeout(timer)
		}
	}, [items, refresh])

	const run = async (fn: () => Promise<T[]>, after?: () => void) => {
		setBusy(true)
		setActionError(null)
		try {
			setItems(await fn())
			after?.()
		} catch (error) {
			setActionError(errorMessage(error))
		}
		setBusy(false)
	}

	return { busy, error: actionError ?? loadError, items, run }
}
