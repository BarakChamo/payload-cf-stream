/** @description Checks of untrusted request bodies, as Mux makes them. */
import type { MuxAssetMeta, MuxNewAssetSettings } from '../../providers/mux/types.js'
import { isRecord } from '../shared/http.js'

const SIZE = /^-?\d+(?:\.\d+)?(?:%|px)$/u

const OVERLAY_CHECKS: Record<string, (v: string) => boolean> = {
	height: (v) => SIZE.test(v),
	horizontal_align: (v) => ['left', 'center', 'right'].includes(v),
	horizontal_margin: (v) => SIZE.test(v),
	opacity: (v) => /^\d+(?:\.\d+)?%$/u.test(v),
	vertical_align: (v) => ['top', 'middle', 'bottom'].includes(v),
	vertical_margin: (v) => SIZE.test(v),
	width: (v) => SIZE.test(v),
}

const isValidOverlayEntry = ([key, value]: [string, unknown]): boolean => {
	const check = Object.hasOwn(OVERLAY_CHECKS, key) ? OVERLAY_CHECKS[key] : undefined
	return check !== undefined && check(String(value))
}

/**
 * @description Mux's checks of overlay inputs: an image URL, valid alignments, percentages or
 * pixels. Returns the error message, or null.
 */
export const invalidOverlay = (inputs: unknown): null | string => {
	for (const input of Array.isArray(inputs) ? (inputs as unknown[]) : []) {
		const overlay = isRecord(input) ? input.overlay_settings : undefined
		const url = isRecord(input) && typeof input.url === 'string' ? input.url : ''
		if (Boolean(overlay) && !/^https?:\/\//u.test(url)) {
			return 'An overlay input needs an image url'
		}
		const settings = typeof overlay === 'object' && overlay !== null ? overlay : {}
		const bad = Object.entries(settings).find((entry) => !isValidOverlayEntry(entry))
		if (bad) {
			return `overlay_settings.${bad[0]} is invalid`
		}
	}
	return null
}

const isOptional = (value: unknown, check: (v: unknown) => boolean): boolean =>
	value === undefined || check(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const isStringArray = (value: unknown): boolean =>
	Array.isArray(value) && value.every((v) => isString(v))

/** @description An asset's `meta`: its known fields, when present, are strings. */
export const isAssetMeta = (value: unknown): value is MuxAssetMeta =>
	isRecord(value) &&
	isOptional(value.creator_id, isString) &&
	isOptional(value.external_id, isString) &&
	isOptional(value.title, isString)

const isInput = (value: unknown): boolean =>
	isRecord(value) && isOptional(value.overlay_settings, isRecord) && isOptional(value.url, isString)

/**
 * @description True when a body has the shape of new-asset settings (the fields the fake reads
 * have the right types); the settings are kept as sent.
 */
export const isNewAssetSettings = (value: unknown): value is MuxNewAssetSettings =>
	isRecord(value) &&
	isOptional(value.inputs, (v) => Array.isArray(v) && v.every((input) => isInput(input))) &&
	isOptional(value.max_resolution_tier, isString) &&
	isOptional(value.meta, isAssetMeta) &&
	isOptional(value.passthrough, isString) &&
	isOptional(value.playback_policies, isStringArray) &&
	isOptional(value.test, (v) => typeof v === 'boolean') &&
	isOptional(value.video_quality, isString)
