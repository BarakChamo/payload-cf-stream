/**
 * @description `payload-video-streaming orphans`: lists provider videos no document references (a dry run), and
 * deletes them with `--delete`. Boots the app's Payload, like Payload's own CLI.
 */
import type { Payload } from 'payload'

import { getVideo } from '../service.js'
import type { CleanupOrphansResult } from '../types.js'
import { errorMessage, isNonEmptyString } from '../utils/guards.js'
import { parseOrphansArgs } from './args.js'
import { loadPayload } from './loadPayload.js'

export interface OrphansCliIO {
	error?: (line: string) => void
	log?: (line: string) => void
	/** @description A running Payload (tests); default: boot the app's config. */
	payload?: Payload
}

const formatBytes = (bytes: number): string => {
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	let value = bytes
	let unit = 0
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024
		unit += 1
	}
	return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

const formatDuration = (seconds: number): string => {
	const s = Math.round(seconds)
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** @description A number that is set and truthy (not 0 or NaN). */
const isTruthyNumber = (value: null | number | undefined): value is number =>
	value !== undefined && value !== null && value !== 0 && !Number.isNaN(value)

type Orphan = CleanupOrphansResult['orphans'][number]

/** @description What happened to an orphan: nothing in a dry run, else deleted or why not. */
const orphanState = (dryRun: boolean, o: Orphan): string => {
	if (dryRun) {
		return ''
	}
	return o.deleted ? ' deleted' : ` NOT deleted: ${o.deleteError ?? 'skipped'}`
}

/** @description The result as lines for a terminal. */
export const formatOrphans = (result: CleanupOrphansResult): string[] => {
	const lines: string[] = []
	const filter = result.creator === null ? 'every creator' : `creator "${result.creator}"`
	lines.push(
		`Checked ${result.scanned} video(s) on ${result.providers.join(', ') || 'no provider'} (${filter}, older than ${result.olderThanDays} day(s)).`,
	)
	if (result.recent) {
		lines.push(
			`Skipped ${result.recent} unreferenced video(s) newer than ${result.olderThanDays} day(s).`,
		)
	}
	if (result.orphans.length === 0) {
		lines.push('No orphaned videos.')
		return lines
	}
	lines.push(
		result.dryRun
			? `${result.orphans.length} orphaned video(s) would be deleted:`
			: `${result.orphans.length} orphaned video(s):`,
	)
	for (const o of result.orphans) {
		const details = [
			isNonEmptyString(o.createdAt) ? `created ${o.createdAt.slice(0, 10)}` : 'created ?',
			...((o.size ?? 0) > 0 ? [formatBytes(o.size ?? 0)] : []),
			...(isTruthyNumber(o.duration) ? [formatDuration(o.duration)] : []),
			...(isNonEmptyString(o.creator) ? [`creator ${o.creator}`] : []),
			...(o.reason === 'failedDelete' ? ['delete failed earlier'] : []),
		]
		lines.push(
			`  ${o.provider}  ${o.assetId}  "${o.title ?? ''}"  ${details.join(', ')}${orphanState(result.dryRun, o)}`,
		)
	}
	if (result.dryRun) {
		lines.push('Dry run: nothing was deleted. Run again with --delete to delete them.')
	} else {
		lines.push(`Deleted ${result.deleted}, failed ${result.failed}.`)
	}
	if (result.creator === null) {
		lines.push(
			'No creator filter: if other apps share this account, pass --creator or set `orphans.creator`.',
		)
	}
	return lines
}

export const runOrphans = async (argv: string[], io: OrphansCliIO = {}): Promise<number> => {
	const log = io.log ?? ((line: string) => process.stdout.write(`${line}\n`))
	const error = io.error ?? ((line: string) => process.stderr.write(`${line}\n`))
	let options: ReturnType<typeof parseOrphansArgs>
	try {
		options = parseOrphansArgs(argv)
	} catch (error_) {
		error(errorMessage(error_))
		return 1
	}
	const payload = io.payload ?? (await loadPayload(options.config))
	try {
		const result = await getVideo(payload).cleanupOrphans({
			creator: options.creator,
			dryRun: !options.delete,
			olderThanDays: options.olderThanDays,
			provider: options.provider,
		})
		if (options.json) {
			log(JSON.stringify(result, null, 2))
		} else {
			for (const line of formatOrphans(result)) {
				log(line)
			}
		}
		return result.failed ? 1 : 0
	} catch (error_) {
		error(errorMessage(error_))
		return 1
	} finally {
		if (!io.payload) {
			await payload.destroy().catch(() => {
				// Best effort: the command's result is already decided.
			})
		}
	}
}
