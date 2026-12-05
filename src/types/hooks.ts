/** @description Access, moderation and lifecycle callback shapes (see `../types.ts`). */
import type { PayloadRequest } from 'payload'

import type { VideoStatus } from '../core/status.js'
import type { VideoDoc, VideoModerationStatus } from './videoDoc.js'

export interface VideoAccessArgs {
	/** @description The video document, when the operation targets an existing video. */
	doc?: VideoDoc
	req: PayloadRequest
}

/** @description Extra access check layered on top of the collection's own access control. */
export type VideoAccess = (args: VideoAccessArgs) => boolean | Promise<boolean>
/** @description Arguments of the lifecycle hooks (`hooks` option). */
export interface VideoStatusChangeArgs {
	doc: VideoDoc
	/** @description The document before the change; undefined when it was just created. */
	previousDoc?: VideoDoc
	/** @description Null when the document was just created. */
	previousStatus: null | VideoStatus
	req: PayloadRequest
	status: VideoStatus
}

export type VideoLifecycleHook = (args: VideoStatusChangeArgs) => Promise<void> | void

/**
 * @description What `upload.validate` is asked about. Exactly one of `size` (browser upload) or
 * `url` (import) is set.
 */
export interface VideoUploadCheck {
	/** @description The document being replaced, if any. */
	doc?: VideoDoc
	filename?: string
	provider: string
	req: PayloadRequest
	size?: number
	/** @description MIME type reported by the browser, when known. */
	type?: string
	url?: string
}

/** @description The settings of `ownership`, resolved. */
export interface ResolvedOwnership {
	/** @description Who may change a video's owner. Server code without a user always may. */
	canAssign: (args: { req: PayloadRequest }) => boolean | Promise<boolean>
	field: string
	/** @description The auth collection owners belong to. */
	relationTo: string
}

/** @description The settings of `moderation`, resolved. */
export interface ResolvedModeration {
	/** @description Who may approve or reject videos. Server code without a user always may. */
	canModerate: (args: { req: PayloadRequest }) => boolean | Promise<boolean>
	/** @description The status of a new video. */
	defaultStatus: (args: {
		canModerate: boolean
		req: PayloadRequest
	}) => Promise<VideoModerationStatus> | VideoModerationStatus
	field: string
}
