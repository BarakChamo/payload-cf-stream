/** @description The first half of `VideoPluginOptions` (see `./pluginOptions.ts`). */
import type { CollectionConfig, PayloadRequest } from 'payload'

import type { StatsAdminSection, StatsRangeName } from '../core/stats.js'
import type {
	ResolvedModeration,
	ResolvedOwnership,
	VideoAccess,
	VideoLifecycleHook,
} from './hooks.js'

/**
 * @description Access, collection, hooks, moderation, ownership and stats options of
 * `VideoPluginOptions`.
 */
export interface VideoPluginBaseOptions {
	/**
	 * @description Extra access checks. Collection access (read/create/update/delete) is always enforced first;
	 * these let you restrict plugin-specific actions further.
	 */
	access?: {
		/**
		 * @description Manage captions / audio tracks / downloads / sync. Default: collection `update`
		 * access.
		 */
		manage?: VideoAccess
		/**
		 * @description Who may receive playback URLs (including signed tokens) via the playback endpoint.
		 * Default: anyone with collection `read` access to the video.
		 */
		playback?: VideoAccess
		/**
		 * @description Who may read viewing stats. Default: collection `update` access to the video;
		 * for library-wide stats, unrestricted `update` access.
		 */
		stats?: VideoAccess
		/**
		 * @description Create uploads / imports. Default: collection `create` access (or `update` when
		 * replacing).
		 */
		upload?: VideoAccess
	}
	/**
	 * @description Extra audio tracks (dubs, other languages): a panel and `/:id/audio-tracks`
	 * endpoints. On by default; `false` turns them off.
	 */
	audioTracks?:
		| false
		| {
				/**
				 * @description An upload collection (e.g. `media`) for audio files. The provider downloads
				 * them from their URL, so it must reach them.
				 */
				sourceCollection?: string
				/**
				 * @description The URL the provider downloads a `sourceCollection` file from, e.g. a signed
				 * URL. Default: the file's absolute `url`.
				 */
				sourceUrl?: (args: {
					doc: Record<string, unknown>
					req: PayloadRequest
				}) => Promise<string | undefined> | string | undefined
		  }
	/** @description Collection customisation. */
	collection?: {
		/**
		 * @description Access control for the videos collection, passed straight to Payload. Unset
		 * operations use Payload's defaults (logged-in users only). For example, to show videos to
		 * visitors of a public site: `{ read: () => true }`. Private videos stay protected by
		 * `signedPlayback` and `access.playback`.
		 */
		access?: CollectionConfig['access']
		/**
		 * @description Admin sidebar group. Default: none. A string, or labels per language (`{ en:
		 * 'Media', de: 'Medien' }`), as Payload's `admin.group` takes.
		 */
		adminGroup?: Record<string, string> | string
		/** @description Last chance to modify the generated collection config. */
		override?: (collection: CollectionConfig) => CollectionConfig
		/** @description Default: `videos` */
		slug?: string
	}
	/** @description Provider for new uploads when several are configured. Default: the first one. */
	defaultProvider?: string
	/**
	 * @description Lifecycle hooks, called after a video's `status` changes, whatever changed it (a
	 * webhook, a sync, the sync-pending task or a new upload). They run after the change is saved,
	 * inside the same request, so keep them quick or queue a job. Errors are logged and never undo
	 * the change.
	 */
	hooks?: {
		/**
		 * @description Every status change, including the first status of a new video (`previousStatus:
		 * null`).
		 */
		afterStatusChange?: VideoLifecycleHook
		/**
		 * @description The video failed to upload or process (`status: 'error'`, details in
		 * `doc.error`).
		 */
		onError?: VideoLifecycleHook
		/** @description The video can be played (`status: 'ready'`). */
		onReady?: VideoLifecycleHook
	}
	/**
	 * @description Review new videos before they're shown: adds a `moderation` field (`pending`, `approved`,
	 * `rejected`). It only records the decision: pair it with read access such as
	 * `approvedOrOwner()` to hide unapproved videos. `true` uses the defaults below.
	 */
	moderation?:
		| boolean
		| {
				/**
				 * @description Who may approve or reject. Default: users of the admin user collection
				 * (`admin.user`).
				 */
				canModerate?: ResolvedModeration['canModerate']
				/**
				 * @description Status of new videos. Default: `approved` when the uploader may moderate,
				 * otherwise `pending`.
				 */
				defaultStatus?: ResolvedModeration['defaultStatus']
				/** @description Field name. Default `moderation`. */
				field?: string
		  }
	/**
	 * @description Record who uploaded each video: adds an `owner` relationship, set from the
	 * logged-in user when a video is created and protected from changes by other users. It doesn't
	 * restrict anything by itself: use it in access control, e.g. `ownerOr(isAdmin)` from this
	 * package. `true` uses the defaults below.
	 */
	ownership?:
		| boolean
		| {
				/**
				 * @description Who may change a video's owner. Default: nobody (server code without a user
				 * always may).
				 */
				canAssign?: ResolvedOwnership['canAssign']
				/** @description Field name. Default `owner`. */
				field?: string
				/**
				 * @description The auth collection of the uploaders. Default: the admin user collection
				 * (`admin.user`).
				 */
				relationTo?: string
		  }
	/** @description Delete the provider's asset when its document is deleted. Default: true. */
	deleteFromProvider?: boolean
	/**
	 * @description Keeps the collection (so your schema/migrations stay stable) but disables endpoints, hooks
	 * and admin components. `providers` may be empty.
	 */
	disabled?: boolean
	/**
	 * @description Viewing stats (`getVideo(payload).stats()`, `GET /:id/stats`), on by default for every provider
	 * that reports them. `false` turns them off (no endpoints).
	 */
	stats?:
		| false
		| {
				/**
				 * @description How long fetched stats are reused, in seconds. Providers rate-limit
				 * analytics queries. Default 900. 0 disables caching.
				 */
				cacheSeconds?: number
				/**
				 * @description The "Viewing stats" panel on each video's edit view (tables; loads when
				 * opened). `false` hides it; the API still works. Shown to users with `access.stats`.
				 */
				admin?:
					| false
					| {
							/** @description Start collapsed. Default false. */
							collapsed?: boolean
							/**
							 * @description Tables to show, in this order. Default: all (`totals`, `daily`,
							 * `countries`, `retention`).
							 */
							sections?: StatsAdminSection[]
					  }
				/** @description Range used when none is given. Default `30d`. */
				defaultRange?: StatsRangeName
				/**
				 * @description Only these providers (ids) serve stats, e.g. when one account's token can't
				 * read analytics. Default: all.
				 */
				providers?: string[]
		  }
	/** @description Posters editors choose in the admin. */
	poster?: {
		/**
		 * @description An upload collection (e.g. `media`) editors can pick poster images from. Without it, posters
		 * are frames or animated clips of the video only.
		 */
		imageCollection?: string
	}
}
