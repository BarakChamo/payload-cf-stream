'use client'

import { useFormFields } from '@payloadcms/ui'

import {
	booleanOrUndefined,
	idOrNullish,
	numberOrNullish,
	stringOrNullish,
	stringOrUndefined,
} from './guards.js'

/** @description The video document's fields as the form holds them (before a sync replaces them). */
export const useVideoFormFields = () => ({
	assetId: useFormFields(([fields]) => stringOrUndefined(fields.assetId?.value)),
	duration: useFormFields(([fields]) => numberOrNullish(fields.duration?.value)),
	errorCode: useFormFields(([fields]) => stringOrNullish(fields['error.code']?.value)),
	errorMessage: useFormFields(([fields]) => stringOrNullish(fields['error.message']?.value)),
	height: useFormFields(([fields]) => numberOrNullish(fields.height?.value)),
	provider: useFormFields(([fields]) => stringOrUndefined(fields.provider?.value)),
	ready: useFormFields(([fields]) => booleanOrUndefined(fields.readyToStream?.value)),
	signed: useFormFields(([fields]) => booleanOrUndefined(fields.signedPlayback?.value)),
	size: useFormFields(([fields]) => numberOrNullish(fields.size?.value)),
	status: useFormFields(([fields]) => stringOrUndefined(fields.status?.value)),
	uploadId: useFormFields(([fields]) => stringOrUndefined(fields.uploadId?.value)),
	watermark: useFormFields(([fields]) => idOrNullish(fields.watermark?.value)),
	width: useFormFields(([fields]) => numberOrNullish(fields.width?.value)),
})
