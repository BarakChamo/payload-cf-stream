import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { BlocksFeature, lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig } from 'payload'
import type { Access } from 'payload'
import {
	ownerOr,
	videoBlockReferences,
	videoField,
	videoOptionsFromEnv,
	videoPlugin,
} from 'payload-video-streaming'
import type { VideoPluginOptions } from 'payload-video-streaming'

import { heroBlock } from '../examples/frontend/custom-block/heroBlockConfig.js'
import { devMember, devUser } from './helpers/credentials.js'
import { envOr, isSet, loadDevEnv } from './helpers/env.js'
import { devProvider, fakeProvider } from './helpers/fake.js'

const dirname = path.dirname(fileURLToPath(import.meta.url))

// oxlint-disable-next-line vitest/require-hook -- not a test: the config needs the .env loaded before it reads it
loadDevEnv()
if (!isSet(process.env.ROOT_DIR)) {
	process.env.ROOT_DIR = dirname
}

/**
 * @description Local development config – no containers needed:
 *
 * - SQLite file database (dev/dev.db)
 * - Every provider configured in .env (`CLOUDFLARE_*`, `MUX_*`, `BUNNY_*`), unless `VIDEO_FAKE=1`;
 *   `VIDEO_PROVIDER` picks the default for new uploads
 * - Otherwise the fake of `VIDEO_PROVIDER` (default `cloudflare`), started by scripts/dev.ts
 */
const provider = devProvider()

// This app's access choices (the plugin leaves access to you; default: logged-in users only):
// - Admin users (`users`) manage every video. Site members (`members`) upload their own from the
//   Frontend (examples/frontend/member-upload), and see and edit only those.
// - Nobody else can list or read video documents. Visitors still watch the videos embedded in the
//   Public pages (`playback.embedded`), except restricted ones: member uploads until an admin approves
//   Them, and signed videos (`signedPlayback`).
const isAdmin: Access = ({ req }) => req.user?.collection === 'users'
const MEMBER_QUOTA = 5
const memberUploads = {
	collection: {
		access: {
			create: ({ req }) => Boolean(req.user),
			delete: ownerOr(isAdmin, { collection: 'members' }),
			read: ownerOr(isAdmin, { collection: 'members' }),
			update: ownerOr(isAdmin, { collection: 'members' }),
		},
	},
	hooks: {
		onError: ({ doc, req }) => {
			req.payload.logger.warn(`Video ${doc.id} failed: ${doc.error?.message ?? 'unknown error'}`)
		},
		onReady: ({ doc, req }) => {
			req.payload.logger.info(`Video ${doc.id} ("${doc.title}") is ready`)
		},
	},
	moderation: true,
	ownership: { relationTo: 'members' },
	upload: {
		allowedTypes: ['video/*', '.mkv', '.mov', '.mp4', '.webm'],
		maxFileSize: 2 * 1024 ** 3,
		// Members may keep a few videos; admins have no limit.
		validate: async ({ req }) => {
			if (req.user?.collection !== 'members') {
				return true
			}
			const { totalDocs } = await req.payload.count({
				collection: 'videos',
				overrideAccess: true,
				req,
				where: { owner: { equals: req.user.id } },
			})
			return (
				totalDocs < MEMBER_QUOTA ||
				`Members can upload up to ${MEMBER_QUOTA} videos. Delete one to upload another.`
			)
		},
	},
	// Editors can use images from the media collection as posters.
	poster: { imageCollection: 'media' },
	// Editors can upload dubs to the media collection (public, so the provider can download them).
	audioTracks: { sourceCollection: 'media' },
	// Watermark profiles (images from `media` too, or a public URL), chosen when uploading.
	watermarks: true,
} satisfies Partial<VideoPluginOptions>

// Lets the E2E suite force resumable (tus) uploads with small files.
const directUploadMaxBytes = isSet(process.env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES)
	? Number(process.env.CLOUDFLARE_STREAM_DIRECT_UPLOAD_MAX_BYTES)
	: undefined
const cloudflareOverrides =
	directUploadMaxBytes === undefined ? {} : { upload: { directUploadMaxBytes } }
// Lets the E2E suite send Mux uploads in several Content-Range chunks with small files.
const muxChunkSize = isSet(process.env.MUX_UPLOAD_CHUNK_SIZE)
	? Number(process.env.MUX_UPLOAD_CHUNK_SIZE)
	: undefined
const muxOverrides =
	muxChunkSize !== undefined && muxChunkSize !== 0 && !Number.isNaN(muxChunkSize)
		? { upload: { chunkSize: muxChunkSize } }
		: {}
const overridesFor = (id: string): object => {
	if (id === 'cloudflare') {
		return cloudflareOverrides
	}
	return id === 'mux' ? muxOverrides : {}
}
const providerOverrides = overridesFor(provider)

const fromEnv =
	process.env.VIDEO_FAKE === '1'
		? null
		: videoOptionsFromEnv({
				...memberUploads,
				cloudflare: cloudflareOverrides,
				mux: muxOverrides,
				videoBlock: true,
			})
// With several accounts in .env, VIDEO_PROVIDER picks where new uploads go (the E2E suite relies on it).
const requestedProvider = process.env.VIDEO_PROVIDER
if (
	fromEnv !== null &&
	isSet(requestedProvider) &&
	fromEnv.providers.some((p) => p.id === requestedProvider)
) {
	fromEnv.defaultProvider = requestedProvider
}

/**
 * @description With the fake: the provider under test, plus (except Bunny, which signs per library)
 * a second instance of it whose videos are all signed, `<provider>-private`, since signing is one
 * setting per provider.
 */
const fakeProviders = async () => [
	await fakeProvider(provider, providerOverrides),
	...(provider === 'bunny'
		? []
		: [
				await fakeProvider(provider, {
					...providerOverrides,
					id: `${provider}-private`,
					label: `${provider === 'mux' ? 'Mux' : 'Cloudflare Stream'} (private)`,
					signedPlayback: true,
				}),
			]),
]

/** @description The accounts in .env, or else the fake (see `fakeProviders`). */
const devPluginOptions = async (): Promise<VideoPluginOptions> =>
	fromEnv !== null && fromEnv.providers.length > 0
		? fromEnv
		: { ...memberUploads, providers: await fakeProviders(), videoBlock: true }
const pluginOptions = await devPluginOptions()

const databaseUrl = envOr(
	'DATABASE_URL',
	`file:${path.resolve(dirname, envOr('DEV_DB_FILE', 'dev.db'))}`,
)

export default buildConfig({
	admin: {
		autoLogin:
			process.env.DEV_AUTOLOGIN === '0'
				? false
				: { email: devUser.email, password: devUser.password },
		importMap: { baseDir: path.resolve(dirname) },
		user: 'users',
	},
	// Your own strings win over the plugin's admin strings (see docs/i18n.md). The E2E suite checks
	// this override shows up above the videos list.
	i18n: {
		translations: {
			en: {
				'payload-video-streaming': {
					listIntro: 'Uploads go straight from your browser to {{provider}}.',
				},
			},
		},
	},
	collections: [
		{ slug: 'users', auth: true, fields: [] },
		{
			// Images and audio files: video posters (`poster.imageCollection`) and dubs (`audioTracks.sourceCollection`).
			slug: 'media',
			access: { read: () => true },
			fields: [{ name: 'alt', type: 'text' }],
			upload: { staticDir: path.resolve(dirname, envOr('DEV_MEDIA_DIR', 'media')) },
		},
		{
			// Site members: they sign in on the frontend, not in the admin.
			slug: 'members',
			access: {
				admin: () => false,
				create: isAdmin,
				delete: isAdmin,
				read: ({ req }) => Boolean(req.user),
				update: isAdmin,
			},
			auth: true,
			fields: [{ name: 'name', type: 'text' }],
		},
		{
			slug: 'posts',
			admin: { useAsTitle: 'title' },
			fields: [{ name: 'title', type: 'text' }, videoField({ name: 'video' })],
		},
		{
			// Video blocks in a layout builder and in rich text; rendered by the routes in app/(frontend).
			slug: 'pages',
			access: { read: () => true },
			admin: { useAsTitle: 'title' },
			fields: [
				{ name: 'title', type: 'text', required: true },
				videoField({ name: 'heroVideo', label: 'Hero video' }),
				// The plugin's video block and a block of your own with a video (examples/frontend/custom-block).
				{ name: 'layout', type: 'blocks', ...videoBlockReferences('video', 'hero') },
				{
					name: 'content',
					type: 'richText',
					editor: lexicalEditor({
						features: ({ defaultFeatures }) => [
							...defaultFeatures,
							BlocksFeature({ blocks: ['video'] }),
						],
					}),
				},
			],
		},
	],
	blocks: [heroBlock],
	db: sqliteAdapter({
		// Wait for a concurrent write instead of failing at once (several requests write while a page loads).
		busyTimeout: 5000,
		client: {
			url: databaseUrl,
		},
	}),
	onInit: async (payload) => {
		const { totalDocs } = await payload.count({
			collection: 'users',
			overrideAccess: true,
			where: { email: { equals: devUser.email } },
		})
		if (totalDocs === 0) {
			await payload.create({ collection: 'users', data: devUser, overrideAccess: true })
		}
		const members = await payload.count({
			collection: 'members',
			overrideAccess: true,
			where: { email: { equals: devMember.email } },
		})
		if (members.totalDocs === 0) {
			await payload.create({
				collection: 'members',
				data: { ...devMember, name: 'Dev Member' },
				overrideAccess: true,
			})
		}
	},
	plugins: [videoPlugin(pluginOptions)],
	secret: envOr('PAYLOAD_SECRET', 'dev-secret-change-me'),
	telemetry: false,
	typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})
