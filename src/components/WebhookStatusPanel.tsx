'use client'

import React, { useEffect, useState } from 'react'

import type { WebhookStatus } from '../types.js'
import type { PluginApi } from './api.js'

import { colors, styles } from './styles.js'

const ago = (iso: string): string => {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000))
  if (seconds < 60) {
    return 'just now'
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return `${minutes} min ago`
  }
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

type Tone = 'error' | 'muted' | 'success' | 'warning'

/** Renders `code` spans in setup text (it's written for the CLI and docs too). */
const withCode = (text: string): React.ReactNode =>
  text.split(/(`[^`]+`)/).map((part, i) =>
    part.startsWith('`') && part.endsWith('`') ? (
      <code key={i} style={{ fontSize: '0.95em' }}>
        {part.slice(1, -1)}
      </code>
    ) : (
      part
    ),
  )

/** One line per provider: what its webhook is doing, and how to fix or set it up. */
const describe = (s: WebhookStatus): { text: string; tone: Tone } => {
  if (!s.configured) {
    return {
      text: 'off. Videos update while someone has them open in the admin, or with syncPendingTask.',
      tone: 'muted',
    }
  }
  const rejectedLast = s.lastRejection && (!s.lastDelivery || s.lastRejection.at > s.lastDelivery.at)
  if (rejectedLast) {
    const hint = s.lastRejection!.status === 401 && s.setup ? ` Check that ${s.setup.secret} is ${s.setup.secretLocation}.` : ''
    return { text: `refused the last delivery (${s.lastRejection!.reason}, ${ago(s.lastRejection!.at)}).${hint}`, tone: 'error' }
  }
  if (s.lastDelivery) {
    return { text: `working, last delivery ${ago(s.lastDelivery.at)}.`, tone: 'success' }
  }
  return { text: 'configured, nothing received yet. Check that the URL below is registered.', tone: 'warning' }
}

/** Webhook setup and health for each provider, above the videos list. Hidden from users who can't manage every video. */
export const WebhookStatusPanel: React.FC<{ api: PluginApi }> = ({ api }) => {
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
    <div data-testid="video-webhook-status" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {statuses.map((s) => {
        const { text, tone } = describe(s)
        return (
          <details data-provider={s.provider} data-tone={tone} key={s.provider}>
            <summary style={{ ...styles.muted, cursor: 'pointer' }}>
              <span style={{ color: tone === 'muted' ? colors.muted : colors[tone] }}>
                {s.label} webhook: {withCode(text)}
              </span>{' '}
              {s.configured ? 'Details' : 'Set up'}
            </summary>
            <div style={{ ...styles.muted, display: 'flex', flexDirection: 'column', gap: 6, padding: '6px 0 6px 16px' }}>
              <div style={styles.actions}>
                <span>URL to register:</span>
                <code data-testid="video-webhook-url">{s.url}</code>
                <button
                  onClick={() => void navigator.clipboard?.writeText(s.url).catch(() => undefined)}
                  style={{ ...styles.button, padding: '2px 8px' }}
                  type="button"
                >
                  Copy
                </button>
              </div>
              {s.url.startsWith('/') && <span>{withCode('Set `serverURL` in your Payload config to see the full URL.')}</span>}
              {s.setup && (
                <ol style={{ margin: 0, paddingLeft: 18 }}>
                  {s.setup.steps.map((step) => (
                    <li key={step}>{withCode(step)}</li>
                  ))}
                </ol>
              )}
              <span>
                {withCode(
                  "Providers can't reach localhost: in development, expose it with a tunnel (e.g. `cloudflared tunnel --url http://localhost:3000`) or rely on admin polling.",
                )}
              </span>
            </div>
          </details>
        )
      })}
    </div>
  )
}
