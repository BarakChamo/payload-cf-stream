/**
 * @description Access-control helpers for the videos collection, for sites where members upload
 * their own videos. Nothing here is applied by default: the collection keeps whatever access you
 * configure. Use them in `collection.access`, e.g. `{ read: approvedOrOwner(), update:
 * ownerOr(isAdmin), delete: ownerOr(isAdmin) }`.
 */
import type { Access, AccessArgs, AccessResult, Where } from 'payload'

import { isNonEmptyString, isRecord } from './utils/guards.js'

const combine = (results: AccessResult[]): AccessResult => {
	if (results.some((r) => r === true)) {
		return true
	}
	const wheres = results.filter((r): r is Where => isRecord(r))
	const [first] = wheres
	if (first === undefined) {
		return false
	}
	return wheres.length === 1 ? first : { or: wheres }
}

/**
 * @description Allows what any of the given access functions allows: `true` if one returns `true`, otherwise the
 * `or` of the query constraints they return, otherwise `false`.
 */
export const anyOf =
	(...checks: Access[]): Access =>
	async (args: AccessArgs) =>
		combine(await Promise.all(checks.map(async (check) => check(args))))

/**
 * @description Videos owned by the logged-in user (needs `ownership` in the plugin options). Users
 * from other auth collections than `collection` (when given) own nothing.
 */
export const isVideoOwner =
	({ collection, field = 'owner' }: { collection?: string; field?: string } = {}): Access =>
	({ req }) => {
		const user: unknown = req.user
		if (!isRecord(user)) {
			return false
		}
		const userCollection = user.collection
		if (
			isNonEmptyString(collection) &&
			isNonEmptyString(userCollection) &&
			userCollection !== collection
		) {
			return false
		}
		return { [field]: { equals: user.id } }
	}

/** @description Videos a moderator approved (needs `moderation` in the plugin options). */
export const isApprovedVideo =
	({ field = 'moderation' }: { field?: string } = {}): Access =>
	() => ({ [field]: { equals: 'approved' } })

/**
 * @description `access` or ownership: e.g. `ownerOr(isAdmin)` lets admins edit every video and
 * members their own.
 */
export const ownerOr = (access: Access, options: Parameters<typeof isVideoOwner>[0] = {}): Access =>
	anyOf(access, isVideoOwner(options))

/**
 * @description Read access for member uploads: approved videos for everyone, plus each user's own videos in any
 * state. Pass `or` to let some users (e.g. moderators) read everything.
 */
export const approvedOrOwner = ({
	moderationField,
	or,
	ownerCollection,
	ownerField,
}: {
	moderationField?: string
	or?: Access
	ownerCollection?: string
	ownerField?: string
} = {}): Access =>
	anyOf(
		...(or ? [or] : []),
		isApprovedVideo({ field: moderationField }),
		isVideoOwner({ collection: ownerCollection, field: ownerField }),
	)
