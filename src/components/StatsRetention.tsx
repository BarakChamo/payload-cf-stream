'use client'

import React from 'react'

import { formatDuration } from './format.js'
import type { StatsTableProps } from './statsFormat.js'
import { useT } from './useT.js'

const RETENTION_POINTS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]

/** @description Audience retention at every tenth of the video, with times when the length is known. */
export function StatsRetention({
	duration,
	format,
	stats,
}: Omit<StatsTableProps, 'has'> & { duration?: null | number }): React.JSX.Element | null {
	const t = useT()
	const values = stats.retention ?? []
	if (values.length === 0) {
		return null
	}
	return (
		<section className="pvs-section">
			<h5 className="pvs-table-title">{t('payload-video-streaming:statsRetention')}</h5>
			<div className="pvs-table">
				<table data-testid="video-stats-retention">
					<thead>
						<tr>
							<th>{t('payload-video-streaming:statsPosition')}</th>
							<th className="pvs-num">{t('payload-video-streaming:statsStillWatching')}</th>
						</tr>
					</thead>
					<tbody>
						{RETENTION_POINTS.map((point) => {
							const value = values[Math.round(point * (values.length - 1))] ?? 0
							return (
								<tr key={point}>
									<td>
										{format.percent.format(point)}
										{duration !== undefined &&
										duration !== null &&
										duration !== 0 &&
										!Number.isNaN(duration) ? (
											<span className="pvs-muted"> ({formatDuration(point * duration)})</span>
										) : null}
									</td>
									<td className="pvs-num">{format.percent.format(value)}</td>
								</tr>
							)
						})}
					</tbody>
				</table>
			</div>
		</section>
	)
}
