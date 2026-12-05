/**
 * @description Compile-time checks that our hand-written Cloudflare types agree with the official SDK's.
 * `cloudflare` is a dev dependency used for its types only: this file emits no code and its
 * declarations reference nothing (`scripts/check-dist.ts` verifies that).
 */
import type { Audio } from 'cloudflare/resources/stream/audio-tracks'
import type { Video } from 'cloudflare/resources/stream/stream'

import type { StreamAudioTrack, StreamVideoState } from './types.js'

type Equals<A, B> =
	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the canonical exact type-equality check; each T is a probe used once by design
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Assert<T extends true> = T

type SdkState = NonNullable<NonNullable<Video['status']>['state']>

// Every state the SDK knows is one we map to a neutral status, and vice versa.
type _States = Assert<Equals<SdkState, StreamVideoState>>

// Audio track statuses and fields match the SDK's.
type _AudioStatus = Assert<
	Equals<NonNullable<Audio['status']>, NonNullable<StreamAudioTrack['status']>>
>
type _AudioKeys = Assert<Equals<keyof Audio, keyof StreamAudioTrack>>
