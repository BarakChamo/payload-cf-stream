/**
 * Compile-time checks that our hand-written Cloudflare types agree with the official SDK's.
 * `cloudflare` is a dev dependency used for its types only: this file emits no code and its
 * declarations reference nothing (`scripts/check-dist.ts` verifies that).
 */
import type { Video } from 'cloudflare/resources/stream/stream'

import type { StreamVideoState } from './types.js'

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Assert<T extends true> = T

type SdkState = NonNullable<NonNullable<Video['status']>['state']>

// Every state the SDK knows is one we map to a neutral status, and vice versa.
type _States = Assert<Equals<SdkState, StreamVideoState>>
