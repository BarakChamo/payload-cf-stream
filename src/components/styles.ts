import type { CSSProperties } from 'react'

/**
 * Inline styles using Payload theme variables with fallbacks, so the components look native on
 * Payload 4 (`--color-*`) and Payload 3 (`--theme-*`) without shipping a stylesheet.
 */
const v = (v4: string, v3: string, fallback: string) => `var(${v4}, var(${v3}, ${fallback}))`

export const colors = {
  bg: v('--color-bg', '--theme-elevation-0', '#fff'),
  border: v('--color-border', '--theme-elevation-150', '#ddd'),
  error: v('--color-error', '--theme-error-500', '#d32f2f'),
  muted: v('--color-text-muted', '--theme-elevation-500', '#777'),
  subtle: v('--color-bg-subtle', '--theme-elevation-50', '#f5f5f5'),
  success: v('--color-success', '--theme-success-500', '#2e7d32'),
  text: v('--color-text', '--theme-text', '#222'),
  warning: v('--color-warning', '--theme-warning-500', '#ed6c02'),
}

export const styles = {
  actions: { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 } satisfies CSSProperties,
  badge: (tone: 'error' | 'muted' | 'success' | 'warning'): CSSProperties => ({
    border: `1px solid ${colors[tone]}`,
    borderRadius: 999,
    color: colors[tone],
    display: 'inline-block',
    fontSize: 12,
    lineHeight: '18px',
    padding: '0 8px',
  }),
  button: {
    background: colors.subtle,
    border: `1px solid ${colors.border}`,
    borderRadius: 4,
    color: colors.text,
    cursor: 'pointer',
    font: 'inherit',
    padding: '6px 12px',
  } satisfies CSSProperties,
  card: {
    background: colors.bg,
    border: `1px solid ${colors.border}`,
    borderRadius: 6,
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    marginBottom: 24,
    padding: 16,
  } satisfies CSSProperties,
  dropzone: (active: boolean): CSSProperties => ({
    alignItems: 'center',
    background: active ? colors.subtle : 'transparent',
    border: `2px dashed ${active ? colors.text : colors.border}`,
    borderRadius: 6,
    cursor: 'pointer',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    justifyContent: 'center',
    padding: 32,
    textAlign: 'center',
  }),
  error: { color: colors.error, fontSize: 13 } satisfies CSSProperties,
  heading: { fontSize: 14, fontWeight: 600, margin: 0 } satisfies CSSProperties,
  input: {
    background: colors.bg,
    border: `1px solid ${colors.border}`,
    borderRadius: 4,
    color: colors.text,
    font: 'inherit',
    padding: '6px 8px',
  } satisfies CSSProperties,
  muted: { color: colors.muted, fontSize: 13 } satisfies CSSProperties,
  player: {
    aspectRatio: '16 / 9',
    background: '#000',
    border: 0,
    borderRadius: 4,
    width: '100%',
  } satisfies CSSProperties,
  progressOuter: {
    background: colors.subtle,
    borderRadius: 4,
    height: 8,
    overflow: 'hidden',
    width: '100%',
  } satisfies CSSProperties,
  progressInner: (pct: number): CSSProperties => ({
    background: colors.success,
    height: '100%',
    transition: 'width 200ms',
    width: `${Math.max(0, Math.min(100, pct))}%`,
  }),
  row: { alignItems: 'center', display: 'flex', gap: 12, justifyContent: 'space-between' } satisfies CSSProperties,
  table: { borderCollapse: 'collapse', fontSize: 13, width: '100%' } satisfies CSSProperties,
  td: { borderTop: `1px solid ${colors.border}`, padding: '6px 4px' } satisfies CSSProperties,
}

export const statusTone = (status?: null | string): 'error' | 'muted' | 'success' | 'warning' =>
  status === 'ready' ? 'success' : status === 'error' ? 'error' : status ? 'warning' : 'muted'

export const STATUS_TEXT: Record<string, string> = {
  downloading: 'Downloading from URL',
  error: 'Error',
  inprogress: 'Encoding',
  'live-inprogress': 'Live',
  pendingupload: 'Waiting for upload',
  queued: 'Queued for encoding',
  ready: 'Ready',
}

export const formatBytes = (bytes?: null | number): string => {
  if (!bytes || bytes <= 0) {
    return '—'
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

export const formatDuration = (seconds?: null | number): string => {
  if (seconds === null || seconds === undefined || seconds < 0) {
    return '—'
  }
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`
}
