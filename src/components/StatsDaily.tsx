'use client'

import React from 'react'

import type { StatsTableProps } from './statsFormat.js'
import { watchText } from './statsFormat.js'
import { useT } from './useT.js'

/** @description Views and watch time per day, newest first: active days only, or all. */
export function StatsDaily({
	allDays,
	format,
	has,
	onToggleAll,
	stats,
}: StatsTableProps & { allDays: boolean; onToggleAll: () => void }): React.JSX.Element {
	const t = useT()
	const days = stats.series
		.toReversed()
		.filter((p) => allDays || (p.views ?? 0) + (p.watchTimeSeconds ?? 0) > 0)
	return (
		<section className="pvs-section">
			<h5 className="pvs-table-title">{t('payload-video-streaming:statsDaily')}</h5>
			{days.length > 0 ? (
				<div className="pvs-table">
					<table data-testid="video-stats-daily">
						<thead>
							<tr>
								<th>{t('payload-video-streaming:statsDate')}</th>
								{has.views && (
									<th className="pvs-num">{t('payload-video-streaming:statsViews')}</th>
								)}
								{has.watch && (
									<th className="pvs-num">{t('payload-video-streaming:statsWatchTime')}</th>
								)}
							</tr>
						</thead>
						<tbody>
							{days.map((p) => (
								<tr key={p.t}>
									<td>{format.day(p.t)}</td>
									{has.views && <td className="pvs-num">{format.number.format(p.views ?? 0)}</td>}
									{has.watch && <td className="pvs-num">{watchText(p.watchTimeSeconds)}</td>}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}
			<button className="pvs-link" onClick={onToggleAll} type="button">
				{allDays
					? t('payload-video-streaming:statsActiveDays')
					: t('payload-video-streaming:statsAllDays')}
			</button>
		</section>
	)
}
