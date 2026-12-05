'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * A provider-side list (caption or audio tracks): loads it, polls while an item is `processing`, and
 * runs actions that answer with the new list. A background refresh never hides an action's error.
 */
export const useTrackList = <T extends { status?: null | string }>(load: () => Promise<T[]>) => {
  const [items, setItems] = useState<null | T[]>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<null | string>(null)
  const [actionError, setActionError] = useState<null | string>(null)

  const refresh = useCallback(async () => {
    try {
      setItems(await load())
      setLoadError(null)
    } catch (err) {
      setLoadError((err as Error).message)
    }
  }, [load])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!items?.some((item) => item.status === 'processing')) {
      return
    }
    const timer = setTimeout(() => void refresh(), 3000)
    return () => clearTimeout(timer)
  }, [items, refresh])

  const run = async (fn: () => Promise<T[]>, after?: () => void) => {
    setBusy(true)
    setActionError(null)
    try {
      setItems(await fn())
      after?.()
    } catch (err) {
      setActionError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return { busy, error: actionError ?? loadError, items, run }
}
