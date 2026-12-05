/** @description The plugin's options (see `../types.ts`). */
import type { CollectionConfig, PayloadRequest, TaskConfig } from 'payload'

import type { VideoBlockArgs } from '../blocks.js'
import type { VideoProvider } from '../core/provider.js'
import type { VideoUploadCheck } from './hooks.js'
import type { VideoPluginBaseOptions } from './pluginOptionsBase.js'

export interface VideoPluginOptions extends VideoPluginBaseOptions {
	/** @description Playback URL generation. */
	playback?: {
		/**
		 * @description Extend signed tokens so they outlast the video: a video of `duration` seconds
		 * gets at least `duration × factor + marginSeconds` (still capped at the provider's maximum),
		 * so a token never expires while someone is watching. An explicit `expiresIn` passed to
		 * `getPlayback()` or the playback endpoint takes precedence. Default `{ factor: 2,
		 * marginSeconds: 600 }`; `false` always uses `expiresIn`.
		 */
		coverDuration?: { factor?: number; marginSeconds?: number } | boolean
		/**
		 * @description Default signed token lifetime in seconds. Default 3600 (Cloudflare's maximum is
		 * 86400).
		 */
		expiresIn?: number
		/**
		 * @description Populate a virtual `playback` field on every read (REST, GraphQL, Local API).
		 * Signed videos get a fresh token when the reader passes `access.playback`.
		 * Default: true.
		 */
		populateOnRead?: boolean
		/**
		 * @description Visitors can watch the videos embedded in documents they can read
		 * (`videoField()`, video blocks, rich text), even when they can't read the videos collection
		 * itself. Restricted videos are excluded: signed playback, unapproved ones (with `moderation`),
		 * and those `access.playback` denies. Video documents still can't be listed or fetched by id
		 * without read access. Default true; `false` makes playback follow the videos collection's read
		 * access only.
		 *
		 * Visitors who can read a video only because it's embedded get the fields a player needs
		 * (`EMBEDDED_VIDEO_FIELDS`: title, status, playback, poster, captions…), not internal ones such
		 * as the owner, `meta` or the provider's raw data.
		 */
		embedded?: boolean
		/**
		 * @description More fields visitors get on embedded videos, e.g. fields you added with
		 * `collection.override`.
		 */
		embeddedFields?: string[]
	}
	/** @description The video providers, e.g. `[cloudflareStream({ … })]`. Required unless `disabled`. */
	providers: VideoProvider[]
	/**
	 * @description Registers a Payload jobs task that refreshes videos that are still processing. Use
	 * it when webhooks aren't configured (or as a safety net), so documents reach `ready`/`error`
	 * even if nobody has the admin open. Queue it yourself, or pass `cron` (or `schedule`) to run it
	 * automatically.
	 */
	syncPendingTask?:
		| boolean
		| {
				/**
				 * @description When `cron` is set, also add a `jobs.autoRun` entry for `queue` so the task
				 * runs without any other configuration. Set to `false` if you run jobs yourself (e.g. a
				 * worker or `/api/payload-jobs/run`). Default `true`.
				 */
				autoRun?: boolean
				/** @description Max documents refreshed per run. Default 50. */
				batchSize?: number
				/**
				 * @description How often to sync, as a cron expression: 5 fields, or 6 with seconds. For
				 * example `'* * * * *'` (every minute) or `'*\/5 * * * *'` (every 5 minutes). Env:
				 * `VIDEO_SYNC_CRON`.
				 */
				cron?: string
				/** @description Jobs queue the task is scheduled on. Default `videos`. */
				queue?: string
				/** @description Full Payload jobs schedule. Takes precedence over `cron`/`queue`. */
				schedule?: TaskConfig['schedule']
				/** @description Task slug. Default `videoSyncPending`. */
				slug?: string
		  }
	/**
	 * @description Orphan cleanup (`getVideo(payload).cleanupOrphans()`, `npx payload-video-streaming
	 * orphans`): finds provider videos that no document references, and deletes them when asked. See
	 * docs/orphans.md.
	 */
	orphans?: {
		/**
		 * @description Only consider provider videos with this `creator`, so videos other apps keep in
		 * a shared account are never touched. `false` considers every video. Default: the value
		 * `upload.creator` returns for a request without a user, if it returns one (a constant creator
		 * for this site); otherwise every video.
		 */
		creator?: false | string
		/**
		 * @description Videos created less than this many days ago are skipped, so uploads in progress
		 * are kept. Default 7.
		 */
		olderThanDays?: number
		/**
		 * @description Registers a Payload jobs task (default slug `videoCleanupOrphans`) that runs the
		 * cleanup. Like `syncPendingTask`: queue it yourself, or pass `cron` (or `schedule`). It only
		 * reports (a dry run, logged and stored as the job's output) unless `dryRun: false`. Default:
		 * off.
		 */
		task?:
			| boolean
			| {
					/** @description With `cron`, also add a `jobs.autoRun` entry for `queue`. Default `true`. */
					autoRun?: boolean
					/**
					 * @description Cron expression, 5 fields (or 6 with seconds), e.g. `'0 3 * * 0'` (Sundays
					 * at 03:00).
					 */
					cron?: string
					/** @description `false` deletes the orphans it finds. Default `true`: report only. */
					dryRun?: boolean
					/** @description Jobs queue the task is scheduled on. Default `videos`. */
					queue?: string
					/** @description Full Payload jobs schedule. Takes precedence over `cron`/`queue`. */
					schedule?: TaskConfig['schedule']
					/** @description Task slug. Default `videoCleanupOrphans`. */
					slug?: string
			  }
	}
	/** @description Defaults for new videos, for every provider. */
	upload?: {
		/**
		 * @description File types browsers may upload through `POST /upload`: MIME types (`video/mp4`), wildcards
		 * (`video/*`) or extensions (`.mp4`). Checked against the file name and the type the browser
		 * reports. Default: any type (the provider rejects files it can't process).
		 */
		allowedTypes?: string[]
		/** @description `creator` value stored on the video. Default: the uploading user's id. */
		creator?: (req: PayloadRequest) => string | undefined
		/**
		 * @description Longest video, in seconds, for providers that enforce it at upload (Cloudflare).
		 * A request can lower it but not raise it.
		 */
		maxDurationSeconds?: number
		/**
		 * @description Largest file, in bytes, that browsers may upload through `POST /upload`.
		 * Default: no limit.
		 */
		maxFileSize?: number
		/** @description New videos require signed playback URLs. Default false. */
		signedPlayback?: boolean
		/** @description Default poster frame position, in seconds. */
		thumbnailTime?: number
		/**
		 * @description Your own check before every `POST /upload` and `POST /import`, e.g. a per-user quota. Return
		 * `true` to allow it, or a message to refuse it (sent to the browser with status 400).
		 */
		validate?: (args: VideoUploadCheck) => Promise<string | true> | string | true
	}
	/**
	 * @description Register the video block in `config.blocks`, so blocks fields and Lexical can reference it by
	 * slug (`videoBlockReferences('video')`, `BlocksFeature({ blocks: ['video'] })`).
	 * Not needed when you use `videoBlock()` inline. Default false.
	 */
	videoBlock?: boolean | Omit<VideoBlockArgs, 'collectionSlug'>
	/**
	 * @description Watermark profiles: adds a `video-watermarks` collection (name, image, position,
	 * margin, size, opacity) and a "Watermark" choice when uploading, for providers that support
	 * watermarks (Cloudflare profiles, Mux overlays). Watermarks are burned in while a video is
	 * encoded: they can't be changed afterwards. `true` uses the defaults below. Default false.
	 */
	watermarks?:
		| boolean
		| {
				/**
				 * @description Access control for the watermarks collection, passed to Payload. Default:
				 * users with unrestricted `update` access to videos manage watermarks; users who may create
				 * or update videos read them.
				 */
				access?: CollectionConfig['access']
				/**
				 * @description Admin sidebar group. Default: the videos collection's
				 * `collection.adminGroup`.
				 */
				adminGroup?: Record<string, string> | string
				/**
				 * @description The `name` of the watermark new videos get when the upload doesn't choose
				 * one. Uploads can still choose another one, or none. Default: none.
				 */
				default?: string
				/**
				 * @description An upload collection (e.g. `media`) to pick watermark images from. Default:
				 * `poster.imageCollection`.
				 */
				imageCollection?: string
				/** @description Last chance to modify the generated collection config. */
				override?: (collection: CollectionConfig) => CollectionConfig
				/** @description Default `video-watermarks`. */
				slug?: string
		  }
}
