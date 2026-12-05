'use client'

import React from 'react'

import type { StatsTableProps } from './statsFormat.js'
import { watchText } from './statsFormat.js'
import { useT } from './useT.js'

const COUNTRIES_SHOWN = 10

/** @description Views or watch time by country, the top ones or all. */
export function StatsCountries({
	allCountries,
	format,
	has,
	onToggleAll,
	stats,
}: StatsTableProps & { allCountries: boolean; onToggleAll: () => void }): React.JSX.Element | null {
	const t = useT()
	const all = stats.countries ?? []
	if (all.length === 0) {
		return null
	}
	const share = (c: { views?: number; watchTimeSeconds?: number }) =>
		has.views ? (c.views ?? 0) : (c.watchTimeSeconds ?? 0)
	const countryTotal = all.reduce((sum, c) => sum + share(c), 0)
	const countries = all.slice(0, allCountries ? undefined : COUNTRIES_SHOWN)
	return (
		<section className="pvs-section">
			<h5 className="pvs-table-title">{t('payload-video-streaming:statsCountries')}</h5>
			<div className="pvs-table">
				<table data-testid="video-stats-countries">
					<thead>
						<tr>
							<th>{t('payload-video-streaming:statsCountry')}</th>
							{has.views && <th className="pvs-num">{t('payload-video-streaming:statsViews')}</th>}
							{has.watch && (
								<th className="pvs-num">{t('payload-video-streaming:statsWatchTime')}</th>
							)}
							<th className="pvs-num">{t('payload-video-streaming:statsShare')}</th>
						</tr>
					</thead>
					<tbody>
						{countries.map((c) => (
							<tr key={c.country}>
								<td>{format.regions?.of(c.country) ?? c.country}</td>
								{has.views && <td className="pvs-num">{format.number.format(c.views ?? 0)}</td>}
								{has.watch && <td className="pvs-num">{watchText(c.watchTimeSeconds)}</td>}
								<td className="pvs-num">
									{countryTotal ? format.percent.format(share(c) / countryTotal) : '—'}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
			{(all.length > COUNTRIES_SHOWN || allCountries) && (
				<button className="pvs-link" onClick={onToggleAll} type="button">
					{allCountries
						? t('payload-video-streaming:statsTopCountries', { count: COUNTRIES_SHOWN })
						: t('payload-video-streaming:statsAllCountries', { count: all.length })}
				</button>
			)}
		</section>
	)
}
