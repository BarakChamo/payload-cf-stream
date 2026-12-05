'use client'

/**
 * @description A video's viewing stats in tables: totals, by day, by country and audience
 * retention, with what the provider's numbers mean. Loads when opened (providers rate-limit
 * analytics), and stays hidden from users who may not read stats.
 */
import React, { useState } from 'react'

import type { StatsAdminSection, StatsRangeName, VideoStatsResult } from '../core/stats.js'
import { STATS_RANGES } from '../core/stats.js'
import type { PluginApi } from './api.js'
import { StatsCountries } from './StatsCountries.js'
import { StatsDaily } from './StatsDaily.js'
import { useStatsFormat } from './statsFormat.js'
import { StatsRetention } from './StatsRetention.js'
import { StatsTotals } from './StatsTotals.js'
import { Notice, PvsButton } from './ui.js'
import { useT } from './useT.js'
import { useVideoStats } from './useVideoStats.js'

export interface VideoStatsPanelProps {
	api: PluginApi
	collapsed?: boolean
	defaultRange?: StatsRangeName
	/** @description How far back the provider keeps data, in days (ranges beyond it aren't offered). */
	historyDays: number
	id: number | string
	/** @description Video length in seconds, to place retention points in time. */
	duration?: null | number
	sections?: readonly StatsAdminSection[]
}

const ALL_SECTIONS: readonly StatsAdminSection[] = ['totals', 'daily', 'countries', 'retention']

const isRangeName = (name: string): name is StatsRangeName => Object.hasOwn(STATS_RANGES, name)

/** @description The ranges the provider has history for (the shortest always). */
const rangesWithin = (historyDays: number): StatsRangeName[] =>
	Object.keys(STATS_RANGES)
		.filter((r) => isRangeName(r))
		.filter((r, i) => i === 0 || STATS_RANGES[r] <= historyDays + 1)

/** @description Whether the range had no views and no watch time at all. */
const isEmpty = (stats: VideoStatsResult): boolean =>
	(stats.totals.views ?? 0) === 0 && (stats.totals.watchTimeSeconds ?? 0) === 0

export function VideoStatsPanel({
	api,
	collapsed = false,
	defaultRange = '30d',
	duration,
	historyDays,
	id,
	sections = ALL_SECTIONS,
}: VideoStatsPanelProps): React.JSX.Element | null {
	const t = useT()
	const format = useStatsFormat()
	const ranges = rangesWithin(historyDays)
	const [open, setOpen] = useState(!collapsed)
	const [range, setRange] = useState<StatsRangeName>(
		ranges.includes(defaultRange) ? defaultRange : (ranges[0] ?? defaultRange),
	)
	const [allDays, setAllDays] = useState(false)
	const [allCountries, setAllCountries] = useState(false)
	const { error, hidden, loading, reload, reopen, stats } = useVideoStats({ api, id, open, range })

	if (hidden) {
		return null
	}

	const has = {
		views: stats?.totals.views !== undefined,
		watch: stats?.totals.watchTimeSeconds !== undefined,
	}

	const tables: null | Record<StatsAdminSection, React.JSX.Element> = stats && {
		countries: (
			<StatsCountries
				allCountries={allCountries}
				format={format}
				has={has}
				key="countries"
				onToggleAll={() => {
					setAllCountries(!allCountries)
				}}
				stats={stats}
			/>
		),
		daily: (
			<StatsDaily
				allDays={allDays}
				format={format}
				has={has}
				key="daily"
				onToggleAll={() => {
					setAllDays(!allDays)
				}}
				stats={stats}
			/>
		),
		retention: <StatsRetention duration={duration} format={format} key="retention" stats={stats} />,
		totals: <StatsTotals format={format} has={has} key="totals" stats={stats} />,
	}

	return (
		<details
			className="pvs-disclosure pvs-section"
			data-testid="video-stats"
			onToggle={(e) => {
				const next = e.currentTarget.open
				if (next && !open) {
					reopen()
				}
				setOpen(next)
			}}
			open={open}
		>
			<summary className="pvs-subtitle">{t('payload-video-streaming:statsTitle')}</summary>
			<div className="pvs-stack">
				<div className="pvs-row">
					<div
						aria-label={t('payload-video-streaming:statsRange')}
						className="pvs-tabs"
						role="tablist"
					>
						{ranges.map((r) => (
							<button
								aria-selected={r === range}
								className="pvs-tab"
								key={r}
								onClick={() => {
									setRange(r)
								}}
								role="tab"
								type="button"
							>
								{t('payload-video-streaming:statsLastDays', { count: STATS_RANGES[r] })}
							</button>
						))}
					</div>
					<PvsButton disabled={loading} onClick={reload} testId="video-stats-refresh">
						{t('payload-video-streaming:statsRefresh')}
					</PvsButton>
				</div>
				{error !== null && error !== '' && (
					<Notice testId="video-stats-error" tone="danger">
						{t('payload-video-streaming:statsError', { message: error })}
					</Notice>
				)}
				{loading && !stats && (
					<span className="pvs-muted">{t('payload-video-streaming:loading')}</span>
				)}
				{stats && (
					<>
						{stats.clamped && (
							<span className="pvs-muted">
								{t('payload-video-streaming:statsClamped', { from: format.day(stats.from) })}
							</span>
						)}
						{isEmpty(stats) ? (
							<span className="pvs-muted" data-testid="video-stats-empty">
								{t('payload-video-streaming:statsEmpty')}
							</span>
						) : (
							sections.map((s) => tables?.[s])
						)}
						<details className="pvs-disclosure" data-testid="video-stats-definitions">
							<summary>{t('payload-video-streaming:statsDefinitions')}</summary>
							<ul className="pvs-muted pvs-definitions">
								{Object.entries(stats.definitions).map(([metric, text]) => (
									<li key={metric}>{text}</li>
								))}
							</ul>
						</details>
						<span className="pvs-muted" data-testid="video-stats-fetched">
							{t(
								stats.cached
									? 'payload-video-streaming:statsFetchedCached'
									: 'payload-video-streaming:statsFetched',
								{
									time: new Date(stats.fetchedAt).toLocaleString(format.lang),
								},
							)}
						</span>
					</>
				)}
			</div>
		</details>
	)
}
