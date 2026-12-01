'use client'

/**
 * A video upload button for your own (non-admin) frontend, e.g. a creator dashboard. Bytes go
 * straight from the browser to Cloudflare; large files use resumable tus uploads with pause/resume.
 * The signed-in user needs `create` access on the videos collection (and `access.upload`, if set).
 */
import { useMemo } from 'react'

import { createPluginApi, useStreamUpload } from 'payload-cf-stream/client'

export const UploadButton = ({ onUploaded }: { onUploaded?: (id: number | string) => void }) => {
  const api = useMemo(() => createPluginApi('/api', 'cf-stream-videos'), [])
  const { cancel, pause, reset, resume, start, state } = useStreamUpload(api)

  if (state.phase === 'uploading') {
    const pct = state.total ? Math.round((state.loaded / state.total) * 100) : 0
    return (
      <div>
        <progress max={100} value={pct} /> {pct}%
        {state.result.method === 'tus' &&
          (state.paused ? <button onClick={resume}>Resume</button> : <button onClick={pause}>Pause</button>)}
        <button onClick={cancel}>Cancel</button>
      </div>
    )
  }
  if (state.phase === 'done') {
    return (
      <p>
        Uploaded! Cloudflare is processing your video. <button onClick={reset}>Upload another</button>
      </p>
    )
  }
  return (
    <label>
      {state.phase === 'preparing' ? 'Preparing…' : 'Upload a video'}
      <input
        accept="video/*"
        disabled={state.phase === 'preparing'}
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) {
            return
          }
          const result = await start(file, { title: file.name.replace(/\.[^.]+$/, '') })
          if (result) {
            onUploaded?.(result.id)
          }
        }}
        type="file"
      />
      {state.phase === 'error' && <span role="alert">{state.error}</span>}
    </label>
  )
}
