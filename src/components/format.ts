/** Formatting helpers and status labels shared by the admin components. */
import { VIDEO_STATUS_LABELS } from '../core/status.js'

export const statusTone = (status?: null | string): 'error' | 'muted' | 'success' | 'warning' =>
  status === 'ready' ? 'success' : status === 'error' ? 'error' : status ? 'warning' : 'muted'

export const STATUS_TEXT: Record<string, string> = VIDEO_STATUS_LABELS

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
