/**
 * @description Compile-time checks that our hand-written Mux types agree with the official
 * `@mux/ts` SDK's. `@mux/ts` is a dev dependency used for its types only: this file emits no code
 * and its declarations reference nothing (`scripts/check-dist.ts` verifies that).
 */
import type { PlaybackPolicy } from '@mux/ts/resources/shared'
import type { Asset, StaticRendition, Track } from '@mux/ts/resources/video/assets'
import type { Upload } from '@mux/ts/resources/video/uploads'
import type {
	BaseWebhookEvent,
	WebhookAssetTrack,
	WebhookDirectUpload,
} from '@mux/ts/resources/webhooks/webhooks'

import type {
	MuxAsset,
	MuxAssetMeta,
	MuxAssetProgress,
	MuxAssetStatus,
	MuxPlaybackPolicy,
	MuxStaticRendition,
	MuxTrack,
	MuxUpload,
	MuxUploadStatus,
	MuxWebhookEvent,
} from './types.js'

type Equals<A, B> =
	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the canonical exact type-equality check; each T is a probe used once by design
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Assert<T extends true> = T
/**
 * @description Every key of A exists in B with a type assignable to B's (A is a faithful subset of
 * B).
 */
type SubsetOf<A, B> = {
	[K in keyof A]-?: K extends keyof B
		? NonNullable<A[K]> extends NonNullable<B[K]>
			? true
			: false
		: false
}[keyof A] extends true
	? true
	: false

// Every status the SDK knows is one we map to a neutral status, and vice versa.
type _AssetStatus = Assert<Equals<Asset['status'], MuxAssetStatus>>
type _UploadStatus = Assert<Equals<Upload['status'], MuxUploadStatus>>
type _Policy = Assert<Equals<PlaybackPolicy, MuxPlaybackPolicy>>
type _Progress = Assert<Equals<NonNullable<Asset['progress']>['state'], MuxAssetProgress['state']>>
type _Meta = Assert<SubsetOf<MuxAssetMeta, NonNullable<Asset['meta']>>>

// Our response types only use fields the SDK declares, with compatible types.
type _Upload = Assert<SubsetOf<Omit<MuxUpload, 'new_asset_settings'>, Upload>>
type _Asset = Assert<
	SubsetOf<
		Omit<
			MuxAsset,
			| 'created_at'
			| 'errors'
			| 'meta'
			| 'playback_ids'
			| 'progress'
			| 'static_renditions'
			| 'tracks'
		>,
		Asset
	>
>
type _Track = Assert<SubsetOf<Omit<MuxTrack, 'id' | 'type'>, Track>>
type _TrackType = Assert<Equals<NonNullable<Track['type']>, MuxTrack['type']>>
type _RenditionsStatus = Assert<
	Equals<
		NonNullable<NonNullable<Asset['static_renditions']>['status']>,
		NonNullable<NonNullable<MuxAsset['static_renditions']>['status']>
	>
>
type _Rendition = Assert<SubsetOf<Omit<MuxStaticRendition, 'filesize'>, StaticRendition>>
type _WebhookTrack = Assert<
	SubsetOf<Pick<MuxTrack, 'language_code' | 'status' | 'text_source'>, WebhookAssetTrack>
>
type _WebhookUpload = Assert<Equals<WebhookDirectUpload['status'], MuxUploadStatus>>
type _Event = Assert<
	SubsetOf<Pick<MuxWebhookEvent, 'created_at' | 'id' | 'type'>, BaseWebhookEvent>
>
