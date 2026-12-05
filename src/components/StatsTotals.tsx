'use client'

import React from 'react'

import type { StatsTableProps } from './statsFormat.js'
import { watchText } from './statsFormat.js'
import { useT } from './useT.js'

/** @description The range's totals: views, watch time, unique viewers and time per view. */
export function StatsTotals({ format, has, stats }: StatsTableProps): React.JSX.Element {
	const t = useT()
	const { totals } = stats
	const views = totals.views ?? 0
	return (
		<dl className="pvs-facts" data-testid="video-stats-totals">
			{has.views && (
				<div>
					<dt>{t('payload-video-streaming:statsViews')}</dt>
					<dd>{format.number.format(views)}</dd>
				</div>
			)}
			{has.watch && (
				<div>
					<dt>{t('payload-video-streaming:statsWatchTime')}</dt>
					<dd>{watchText(totals.watchTimeSeconds)}</dd>
				</div>
			)}
			{totals.uniqueViewers !== undefined && (
				<div>
					<dt>{t('payload-video-streaming:statsUniqueViewers')}</dt>
					<dd>{format.number.format(totals.uniqueViewers)}</dd>
				</div>
			)}
			{has.views && has.watch && views > 0 && (
				<div>
					<dt>{t('payload-video-streaming:statsAveragePerView')}</dt>
					<dd>{watchText((totals.watchTimeSeconds ?? 0) / views)}</dd>
				</div>
			)}
		</dl>
	)
}
