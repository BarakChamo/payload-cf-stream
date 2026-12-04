'use client'

/**
 * A video's viewing stats in tables: totals, by day, by country and audience retention, with what the
 * provider's numbers mean. Loads when opened (providers rate-limit analytics), and stays hidden from
 * users who may not read stats.
 */
import { useTranslation } from '@payloadcms/ui'
import React, { useCallback, useEffect, useMemo, useState } from 'react'

import type { StatsAdminSection, StatsRangeName, VideoStatsResult } from '../core/stats.js'
import type { PluginApi } from './api.js'

import { STATS_RANGES } from '../core/stats.js'
import { formatDuration } from './format.js'
import { Notice, PvsButton } from './ui.js'
import { useT } from './useT.js'

export type VideoStatsPanelProps = {
  api: PluginApi
  collapsed?: boolean
  defaultRange?: StatsRangeName
  /** How far back the provider keeps data, in days (ranges beyond it aren't offered). */
  historyDays: number
  id: number | string
  /** Video length in seconds, to place retention points in time. */
  duration?: null | number
  sections?: readonly StatsAdminSection[]
}

const RETENTION_POINTS = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]
const COUNTRIES_SHOWN = 10

export const VideoStatsPanel: React.FC<VideoStatsPanelProps> = ({
  api,
  collapsed = false,
  defaultRange = '30d',
  duration,
  historyDays,
  id,
  sections = ['totals', 'daily', 'countries', 'retention'],
}) => {
  const t = useT()
  const { i18n } = useTranslation()
  const lang = i18n?.language || undefined
  const ranges = (Object.keys(STATS_RANGES) as StatsRangeName[]).filter((r, i) => i === 0 || STATS_RANGES[r] <= historyDays + 1)
  const [open, setOpen] = useState(!collapsed)
  const [range, setRange] = useState<StatsRangeName>(ranges.includes(defaultRange) ? defaultRange : ranges[0]!)
  const [stats, setStats] = useState<null | VideoStatsResult>(null)
  const [error, setError] = useState<null | string>(null)
  const [hidden, setHidden] = useState(false)
  const [loading, setLoading] = useState(false)
  const [allDays, setAllDays] = useState(false)
  const [allCountries, setAllCountries] = useState(false)

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        setStats(await api.stats(id, { range, refresh }))
      } catch (err) {
        const status = (err as { status?: number }).status
        // Not allowed to read stats, or stats are off for this provider: no panel.
        if (status === 401 || status === 403 || status === 404 || status === 501) {
          setHidden(true)
        } else {
          setError((err as Error).message)
        }
      } finally {
        setLoading(false)
      }
    },
    [api, id, range],
  )

  useEffect(() => {
    if (open) {
      void load()
    }
  }, [open, load])

  const number = useMemo(() => new Intl.NumberFormat(lang), [lang])
  const percent = useMemo(() => new Intl.NumberFormat(lang, { maximumFractionDigits: 0, style: 'percent' }), [lang])
  const regions = useMemo(() => {
    try {
      return new Intl.DisplayNames(lang ? [lang] : undefined, { type: 'region' })
    } catch {
      return null
    }
  }, [lang])
  const day = (iso: string) => new Date(iso).toLocaleDateString(lang, { day: 'numeric', month: 'short', timeZone: 'UTC', year: 'numeric' })

  if (hidden) {
    return null
  }

  const has = { views: stats?.totals.views !== undefined, watch: stats?.totals.watchTimeSeconds !== undefined }
  const empty = stats && !(stats.totals.views ?? 0) && !(stats.totals.watchTimeSeconds ?? 0)
  const days = [...(stats?.series ?? [])].reverse().filter((p) => allDays || (p.views ?? 0) + (p.watchTimeSeconds ?? 0) > 0)
  const countryTotal = (stats?.countries ?? []).reduce((sum, c) => sum + (has.views ? (c.views ?? 0) : (c.watchTimeSeconds ?? 0)), 0)
  const countries = (stats?.countries ?? []).slice(0, allCountries ? undefined : COUNTRIES_SHOWN)
  const watch = (seconds?: number) => (seconds === undefined ? '—' : formatDuration(seconds))

  const tables: Record<StatsAdminSection, React.ReactNode> = {
    countries: stats?.countries?.length ? (
      <section className="pvs-section" key="countries">
        <h5 className="pvs-table-title">{t('payload-video-streaming:statsCountries')}</h5>
        <div className="pvs-table">
          <table data-testid="video-stats-countries">
            <thead>
              <tr>
                <th>{t('payload-video-streaming:statsCountry')}</th>
                {has.views && <th className="pvs-num">{t('payload-video-streaming:statsViews')}</th>}
                {has.watch && <th className="pvs-num">{t('payload-video-streaming:statsWatchTime')}</th>}
                <th className="pvs-num">{t('payload-video-streaming:statsShare')}</th>
              </tr>
            </thead>
            <tbody>
              {countries.map((c) => (
                <tr key={c.country}>
                  <td>{regions?.of(c.country) ?? c.country}</td>
                  {has.views && <td className="pvs-num">{number.format(c.views ?? 0)}</td>}
                  {has.watch && <td className="pvs-num">{watch(c.watchTimeSeconds)}</td>}
                  <td className="pvs-num">{countryTotal ? percent.format((has.views ? (c.views ?? 0) : (c.watchTimeSeconds ?? 0)) / countryTotal) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(stats.countries.length > COUNTRIES_SHOWN || allCountries) && (
          <button className="pvs-link" onClick={() => setAllCountries(!allCountries)} type="button">
            {allCountries
              ? t('payload-video-streaming:statsTopCountries', { count: COUNTRIES_SHOWN })
              : t('payload-video-streaming:statsAllCountries', { count: stats.countries.length })}
          </button>
        )}
      </section>
    ) : null,
    daily: (
      <section className="pvs-section" key="daily">
        <h5 className="pvs-table-title">{t('payload-video-streaming:statsDaily')}</h5>
        {days.length ? (
          <div className="pvs-table">
            <table data-testid="video-stats-daily">
              <thead>
                <tr>
                  <th>{t('payload-video-streaming:statsDate')}</th>
                  {has.views && <th className="pvs-num">{t('payload-video-streaming:statsViews')}</th>}
                  {has.watch && <th className="pvs-num">{t('payload-video-streaming:statsWatchTime')}</th>}
                </tr>
              </thead>
              <tbody>
                {days.map((p) => (
                  <tr key={p.t}>
                    <td>{day(p.t)}</td>
                    {has.views && <td className="pvs-num">{number.format(p.views ?? 0)}</td>}
                    {has.watch && <td className="pvs-num">{watch(p.watchTimeSeconds)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <button className="pvs-link" onClick={() => setAllDays(!allDays)} type="button">
          {allDays ? t('payload-video-streaming:statsActiveDays') : t('payload-video-streaming:statsAllDays')}
        </button>
      </section>
    ),
    retention: stats?.retention?.length ? (
      <section className="pvs-section" key="retention">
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
                const values = stats.retention!
                const value = values[Math.round(point * (values.length - 1))] ?? 0
                return (
                  <tr key={point}>
                    <td>
                      {percent.format(point)}
                      {duration ? <span className="pvs-muted"> ({formatDuration(point * duration)})</span> : null}
                    </td>
                    <td className="pvs-num">{percent.format(value)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    ) : null,
    totals: stats ? (
      <dl className="pvs-facts" data-testid="video-stats-totals" key="totals">
        {has.views && (
          <div>
            <dt>{t('payload-video-streaming:statsViews')}</dt>
            <dd>{number.format(stats.totals.views ?? 0)}</dd>
          </div>
        )}
        {has.watch && (
          <div>
            <dt>{t('payload-video-streaming:statsWatchTime')}</dt>
            <dd>{watch(stats.totals.watchTimeSeconds)}</dd>
          </div>
        )}
        {stats.totals.uniqueViewers !== undefined && (
          <div>
            <dt>{t('payload-video-streaming:statsUniqueViewers')}</dt>
            <dd>{number.format(stats.totals.uniqueViewers)}</dd>
          </div>
        )}
        {has.views && has.watch && (stats.totals.views ?? 0) > 0 && (
          <div>
            <dt>{t('payload-video-streaming:statsAveragePerView')}</dt>
            <dd>{watch((stats.totals.watchTimeSeconds ?? 0) / stats.totals.views!)}</dd>
          </div>
        )}
      </dl>
    ) : null,
  }

  return (
    <details
      className="pvs-disclosure pvs-section"
      data-testid="video-stats"
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      open={open}
    >
      <summary className="pvs-subtitle">{t('payload-video-streaming:statsTitle')}</summary>
      <div className="pvs-stack">
        <div className="pvs-row">
          <div aria-label={t('payload-video-streaming:statsRange')} className="pvs-tabs" role="tablist">
            {ranges.map((r) => (
              <button aria-selected={r === range} className="pvs-tab" key={r} onClick={() => setRange(r)} role="tab" type="button">
                {t('payload-video-streaming:statsLastDays', { count: STATS_RANGES[r] })}
              </button>
            ))}
          </div>
          <PvsButton disabled={loading} onClick={() => void load(true)} testId="video-stats-refresh">
            {t('payload-video-streaming:statsRefresh')}
          </PvsButton>
        </div>
        {error && (
          <Notice testId="video-stats-error" tone="danger">
            {t('payload-video-streaming:statsError', { message: error })}
          </Notice>
        )}
        {loading && !stats && <span className="pvs-muted">{t('payload-video-streaming:loading')}</span>}
        {stats && (
          <>
            {stats.clamped && (
              <span className="pvs-muted">{t('payload-video-streaming:statsClamped', { from: day(stats.from) })}</span>
            )}
            {empty ? (
              <span className="pvs-muted" data-testid="video-stats-empty">
                {t('payload-video-streaming:statsEmpty')}
              </span>
            ) : (
              sections.map((s) => tables[s])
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
              {t(stats.cached ? 'payload-video-streaming:statsFetchedCached' : 'payload-video-streaming:statsFetched', {
                time: new Date(stats.fetchedAt).toLocaleString(lang),
              })}
            </span>
          </>
        )}
      </div>
    </details>
  )
}
