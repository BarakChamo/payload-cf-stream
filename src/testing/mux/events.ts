/** @description Mux webhook events: building and signing them. */
import { randomUUID } from 'node:crypto'

import type { MuxAsset, MuxUpload, MuxWebhookEvent } from '../../providers/mux/types.js'
import { createMuxSignatureHeader, MUX_SIGNATURE_HEADER } from '../../providers/mux/webhook.js'
import { isRecord } from '../shared/http.js'

/** @description Builds a webhook event, as Mux would send it. */
export const event = (
	type: string,
	objectType: string,
	objectId: string,
	data: object,
): MuxWebhookEvent => {
	// Not structuredClone: a JSON round trip drops `undefined` fields, as on the wire.
	const wire = JSON.stringify(data)
	const copy: unknown = JSON.parse(wire)
	return {
		attempts: [],
		created_at: new Date().toISOString(),
		data: isRecord(copy) ? copy : {},
		environment: { id: 'fake-env', name: 'Fake' },
		id: randomUUID(),
		object: { id: objectId, type: objectType },
		type,
	}
}

/** @description Signs any event body (e.g. a duplicate or a tampered one). */
export const signedEvent = (
	webhookEvent: MuxWebhookEvent,
	secret: string,
	timestamp?: number,
): { body: string; headers: Record<string, string> } => {
	const body = JSON.stringify(webhookEvent)
	return {
		body,
		headers: {
			'content-type': 'application/json',
			[MUX_SIGNATURE_HEADER]: createMuxSignatureHeader(secret, body, timestamp),
		},
	}
}

/** @description The `video.asset.*` event type for an asset's current status. */
export const assetEventType = (asset: MuxAsset): string => {
	if (asset.status === 'ready') {
		return 'video.asset.ready'
	}
	return asset.status === 'errored' ? 'video.asset.errored' : 'video.asset.updated'
}

const UPLOAD_EVENT_TYPES: Partial<Record<MuxUpload['status'], string>> = {
	asset_created: 'video.upload.asset_created',
	cancelled: 'video.upload.cancelled',
	errored: 'video.upload.errored',
}

/** @description The `video.upload.*` event type for an upload's current status. */
export const uploadEventType = (upload: MuxUpload): string =>
	UPLOAD_EVENT_TYPES[upload.status] ?? 'video.upload.created'
