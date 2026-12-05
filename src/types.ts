/** @description The plugin's public types. */
export { DEFAULT_WATERMARKS_SLUG } from './types/videoDoc.js'
export type {
	VideoDoc,
	VideoModerationStatus,
	VideoPlayback,
	VideoPosterMode,
	WatermarkDoc,
} from './types/videoDoc.js'
export type {
	ResolvedModeration,
	ResolvedOwnership,
	VideoAccess,
	VideoAccessArgs,
	VideoLifecycleHook,
	VideoStatusChangeArgs,
	VideoUploadCheck,
} from './types/hooks.js'
export type { VideoPluginOptions } from './types/pluginOptions.js'
export type {
	AdoptExistingResult,
	CleanupOrphansResult,
	CreateUploadResult,
	OrphanVideo,
	ResolvedVideoOptions,
	ResolvedWatermarks,
	SyncPendingResult,
	WebhookHealth,
	WebhookStatus,
} from './types/results.js'
