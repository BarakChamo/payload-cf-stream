/**
 * @description Compile-time checks that our hand-written Bunny Stream types agree with the types generated from
 * Bunny's OpenAPI spec (`openapi.ts`, regenerate with `npm run generate:bunny-types`). Like the
 * Cloudflare one, this file emits no code and is excluded from the build, so the generated types
 * never reach the published package.
 */
import type { components } from './openapi.js'
import type {
	BunnyAddCaptionRequest,
	BunnyCaption,
	BunnyCreateVideoRequest,
	BunnyFetchVideoRequest,
	BunnyHeatmap,
	BunnyMetaTag,
	BunnyStatistics,
	BunnyTranscodingMessage,
	BunnyTranscribeRequest,
	BunnyUpdateVideoRequest,
	BunnyVideo,
	BunnyVideoStatus,
	BUNNY_ISSUE_CODES,
} from './types.js'

type Schemas = components['schemas']
type Equals<A, B> =
	// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- the canonical exact type-equality check; each T is a probe used once by design
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Assert<T extends true> = T
type Extends<A, B> = [A] extends [B] ? true : false

// Every API status is mapped, and vice versa.
type _Status = Assert<Equals<Schemas['VideoModelStatus'], BunnyVideoStatus>>
// Our issue-code table covers every code.
type _IssueCodes = Assert<
	Equals<
		`${Schemas['IssueCodes']}`,
		Exclude<keyof typeof BUNNY_ISSUE_CODES, keyof (readonly unknown[])>
	>
>

// A video from the API satisfies our type (every field we read exists with a compatible type).
type _Video = Assert<
	Extends<
		Schemas['VideoModel'],
		Omit<BunnyVideo, 'status'> & { status: Schemas['VideoModelStatus'] }
	>
>
type _Caption = Assert<Extends<Schemas['CaptionModel'], BunnyCaption>>
type _MetaTag = Assert<Extends<Schemas['MetaTagModel'], BunnyMetaTag>>
type _Statistics = Assert<Extends<Schemas['VideoStatisticsModel'], BunnyStatistics>>
type _Heatmap = Assert<Extends<Schemas['VideoHeatmapModel'], BunnyHeatmap>>
type _Message = Assert<Extends<Schemas['TranscodingMessageModel'], BunnyTranscodingMessage>>

// What we send is what the API accepts.
type _Create = Assert<Extends<BunnyCreateVideoRequest, Schemas['CreateVideoModel']>>
type _Update = Assert<Extends<BunnyUpdateVideoRequest, Schemas['UpdateVideoModel']>>
type _Fetch = Assert<Extends<BunnyFetchVideoRequest, Schemas['FetchVideoRequest']>>
type _AddCaption = Assert<Extends<BunnyAddCaptionRequest, Schemas['CaptionModelAdd']>>
type _Transcribe = Assert<Extends<BunnyTranscribeRequest, Schemas['TranscribeSettings']>>
