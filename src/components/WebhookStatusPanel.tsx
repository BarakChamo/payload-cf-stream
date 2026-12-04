'use client'

import { CopyToClipboard } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { WebhookStatus } from '../types.js'
import type { PluginApi } from './api.js'
import type { VideoT } from './useT.js'

import './styles.css'
import { withCode } from './ui.js'
import { useT } from './useT.js'

const ago = (t: VideoT, iso: string): string => {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (seconds < 60) {
    return t('payload-video-streaming:agoJustNow')
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return t('payload-video-streaming:agoMinutes', { count: minutes })
  }
  const hours = Math.round(minutes / 60)
  return hours < 48 ? t('payload-video-streaming:agoHours', { count: hours }) : t('payload-video-streaming:agoDays', { count: Math.round(hours / 24) })
}

type Tone = 'error' | 'muted' | 'success' | 'warning'

/** One line per provider: what its webhook is doing, and how to fix or set it up. */
const describe = (t: VideoT, s: WebhookStatus): { text: string; tone: Tone } => {
  if (!s.configured) {
    return { text: t('payload-video-streaming:webhookOff'), tone: 'muted' }
  }
  const rejectedLast = s.lastRejection && (!s.lastDelivery || s.lastRejection.at > s.lastDelivery.at)
  if (rejectedLast) {
    const hint =
      s.lastRejection!.status === 401 && s.setup
        ? ` ${t('payload-video-streaming:webhookCheckSecret', { location: s.setup.secretLocation, secret: s.setup.secret })}`
        : ''
    const refused = t('payload-video-streaming:webhookRefused', { ago: ago(t, s.lastRejection!.at), reason: s.lastRejection!.reason })
    return { text: `${refused}${hint}`, tone: 'error' }
  }
  if (s.lastDelivery) {
    return { text: t('payload-video-streaming:webhookWorking', { ago: ago(t, s.lastDelivery.at) }), tone: 'success' }
  }
  return { text: t('payload-video-streaming:webhookWaiting'), tone: 'warning' }
}

/** Webhook setup and health for each provider, above the videos list. Hidden from users who can't manage every video. */
export const WebhookStatusPanel: React.FC<{ api: PluginApi }> = ({ api }) => {
  const t = useT()
  const [statuses, setStatuses] = useState<null | WebhookStatus[]>(null)

  useEffect(() => {
    let cancelled = false
    api
      .webhookStatus()
      .then(({ providers }) => !cancelled && setStatuses(providers.filter((p) => p.supported)))
      .catch(() => undefined) // no access, or an older server: show nothing
    return () => {
      cancelled = true
    }
  }, [api])

  if (!statuses?.length) {
    return null
  }

  return (
    <div className="pvs-stack" data-testid="video-webhook-status" style={{ gap: 'calc(var(--pvs-space) * 0.4)' }}>
      {statuses.map((s) => {
        const { text, tone } = describe(t, s)
        return (
          <details className="pvs-webhook" data-provider={s.provider} data-tone={tone} key={s.provider}>
            <summary>
              <span className={tone === 'muted' ? 'pvs-muted' : `pvs-webhook__state--${tone}`}>
                {withCode(t('payload-video-streaming:webhookLine', { provider: s.label, state: text }))}
              </span>{' '}
              <span className="pvs-muted">{s.configured ? t('payload-video-streaming:webhookDetails') : t('payload-video-streaming:webhookSetUp')}</span>
            </summary>
            <div className="pvs-webhook__body pvs-muted">
              <div className="pvs-actions">
                <span>{t('payload-video-streaming:webhookUrl')}</span>
                <code data-testid="video-webhook-url">{s.url}</code>
                <CopyToClipboard successMessage={t('payload-video-streaming:copied')} value={s.url} />
              </div>
              {s.url.startsWith('/') && <span>{withCode(t('payload-video-streaming:webhookServerUrl'))}</span>}
              {s.setup && (
                <ol className="pvs-webhook__steps">
                  {s.setup.steps.map((step) => (
                    <li key={step}>{withCode(step)}</li>
                  ))}
                </ol>
              )}
              <span>
                {withCode(t('payload-video-streaming:webhookLocalhost'))}
              </span>
            </div>
          </details>
        )
      })}
    </div>
  )
}
