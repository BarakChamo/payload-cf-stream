/**
 * @description The setup shared by the member-uploads suites: site members uploading their own
 * videos with ownership, moderation, upload rules (size, type, custom validation) and recording
 * lifecycle hooks, against any provider's fake.
 */
import type { Access } from 'payload'

import { approvedOrOwner, ownerOr } from '../../src/access.js'
import type { VideoStatusChangeArgs } from '../../src/types.js'
import { setupTestPayload, SLUG } from '../helpers/payload.js'
import type { TestContext } from '../helpers/payload.js'
import { json, hasRole } from './_helpers.js'
import type { Doc, ErrorResponse, UploadResponse } from './_helpers.js'

export const MAX_SIZE = 50_000
export const QUOTA = 3

export type As = 'admin' | 'editor' | 'viewer'

interface HookCall {
	hook: string
	previous: null | string
	status: string
}

/** @description What the recording hooks saw, and switches that make them misbehave. */
interface HookState {
	calls: HookCall[]
	failHooks: boolean
	renameOnReady: boolean
}

export interface MemberSuite {
	ctx: TestContext
	hooks: HookState
	/** @description The harness users' ids, by role. */
	ids: Record<As, number | string>
}

const isAdmin: Access = ({ req }) => hasRole(req.user, 'admin')
const loggedIn: Access = ({ req }) => Boolean(req.user)

const record = (state: HookState, hook: string) => async (args: VideoStatusChangeArgs) => {
	state.calls.push({ hook, previous: args.previousStatus, status: args.status })
	if (state.renameOnReady && hook === 'onReady') {
		await args.req.payload.update({
			id: args.doc.id,
			collection: SLUG,
			data: { title: 'Renamed by onReady' },
			overrideAccess: true,
			req: args.req,
		})
	}
	if (state.failHooks) {
		throw new Error(`${hook} failed on purpose`)
	}
}

/** @description Boots Payload with the member-uploads options and looks up the users' ids. */
export const setupMemberSuite = async (): Promise<MemberSuite> => {
	const hooks: HookState = { calls: [], failHooks: false, renameOnReady: false }
	const ctx = await setupTestPayload({
		pluginOptions: {
			collection: {
				access: {
					create: loggedIn,
					delete: ownerOr(isAdmin),
					read: approvedOrOwner({ or: isAdmin }),
					update: ownerOr(isAdmin),
				},
			},
			hooks: {
				afterStatusChange: record(hooks, 'afterStatusChange'),
				onError: record(hooks, 'onError'),
				onReady: record(hooks, 'onReady'),
			},
			moderation: {
				canModerate: ({ req }) => hasRole(req.user, 'admin'),
			},
			ownership: true,
			upload: {
				allowedTypes: ['video/*', '.mkv'],
				maxFileSize: MAX_SIZE,
				validate: async ({ req }) => {
					if (!req.user) {
						return true
					}
					const { totalDocs } = await req.payload.count({
						collection: SLUG,
						overrideAccess: true,
						req,
						where: { owner: { equals: req.user.id } },
					})
					return totalDocs < QUOTA || `You can upload at most ${QUOTA} videos`
				},
			},
		},
	})
	const ids: Record<As, number | string> = { admin: 0, editor: 0, viewer: 0 }
	for (const role of ['admin', 'editor', 'viewer'] as const) {
		const { docs } = await ctx.payload.find({
			collection: 'users',
			overrideAccess: true,
			where: { role: { equals: role } },
		})
		const [user] = docs
		if (!user) {
			throw new Error(`No ${role} user`)
		}
		ids[role] = user.id
	}
	return { ctx, hooks, ids }
}

/** @description Clears the recorded hook calls and switches, and deletes every video. */
export const resetMemberSuite = async ({ ctx, hooks }: MemberSuite): Promise<void> => {
	hooks.calls.length = 0
	hooks.failHooks = false
	await ctx.payload.delete({
		collection: SLUG,
		overrideAccess: true,
		where: { id: { exists: true } },
	})
}

/** @description Cleans up in `afterAll`, if `beforeAll` got as far as booting the suite. */
export const cleanupMemberSuite = async (suite: MemberSuite | undefined): Promise<void> => {
	await suite?.ctx.cleanup()
}

/** @description `POST /upload` as `as` (a small MP4 unless `body` says otherwise). */
export const upload = async (ctx: TestContext, as: As, body: object = {}) => {
	const res = await ctx.api('POST', `/${SLUG}/upload`, {
		as,
		body: { filename: 'clip.mp4', size: 1000, type: 'video/mp4', ...body },
	})
	return { body: await json<ErrorResponse & UploadResponse>(res), res }
}

/** @description A document's owner id, whether the owner is populated or not. */
export const ownerId = ({ owner }: Doc) =>
	typeof owner === 'object' && owner !== null ? owner.id : owner
