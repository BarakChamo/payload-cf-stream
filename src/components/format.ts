import { isVideoStatus } from '../core/status.js'
import { STATUS_KEYS } from '../translations/index.js'
/** @description Formatting helpers and status labels shared by the admin components. */
import type { VideoT } from './useT.js'

export const statusTone = (status?: null | string): 'error' | 'muted' | 'success' | 'warning' => {
	if (status === 'ready') {
		return 'success'
	}
	if (status === 'error') {
		return 'error'
	}
	return status === null || status === undefined || status === '' ? 'muted' : 'warning'
}

/** @description A video status as text in the admin's language; unknown values as they are. */
export const statusText = (t: VideoT, status?: null | string): string =>
	isVideoStatus(status)
		? t(STATUS_KEYS[status])
		: (status ?? t('payload-video-streaming:statusUnknown'))

/** @description A BCP 47 language tag such as `en` or `pt-BR`. */
export const LANGUAGE_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u

const STATE_KEYS = {
	error: 'payload-video-streaming:stateError',
	processing: 'payload-video-streaming:stateProcessing',
	ready: 'payload-video-streaming:stateReady',
} as const

/**
 * @description A caption or download state (`ready`, `processing`, `error`) as text; unknown values
 * as they are.
 */
const isStateKey = (state: string): state is keyof typeof STATE_KEYS =>
	Object.hasOwn(STATE_KEYS, state)

export const stateText = (t: VideoT, state: string): string =>
	isStateKey(state) ? t(STATE_KEYS[state]) : state

export const formatBytes = (bytes?: null | number): string => {
	if (bytes === null || bytes === undefined || Number.isNaN(bytes) || bytes <= 0) {
		return '—'
	}
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
	return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export const formatDuration = (seconds?: null | number): string => {
	if (seconds === null || seconds === undefined || seconds < 0) {
		return '—'
	}
	const s = Math.round(seconds)
	const h = Math.floor(s / 3600)
	const m = Math.floor((s % 3600) / 60)
	const sec = s % 60
	return h > 0
		? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
		: `${m}:${String(sec).padStart(2, '0')}`
}
