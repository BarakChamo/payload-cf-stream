'use client'

/**
 * A seek bar with thumbnail previews for players without built-in support (plain hls.js, native
 * `<video>`): hover it to see the frame at that point, click to jump there. It reads the video's
 * storyboard (`source.storyboard`, a WebVTT thumbnails track) with `useStoryboard`.
 *
 * Players with built-in support only need the URL: Vidstack `thumbnails={source.storyboard}`, Plyr
 * `previewThumbnails: { enabled: true, src: source.storyboard }`. See ./README.md.
 */
import { type RefObject, useEffect, useState } from 'react'
import { useStoryboard } from 'payload-video-streaming/react'

const WIDTH = 160

export const StoryboardSeekBar = ({ storyboard, video }: { storyboard: string; video: RefObject<HTMLVideoElement | null> }) => {
  const { frameAt } = useStoryboard(storyboard)
  const [duration, setDuration] = useState(0)
  const [hover, setHover] = useState<null | { left: number; seconds: number }>(null)

  useEffect(() => {
    const el = video.current
    if (!el) {
      return
    }
    const update = () => setDuration(Number.isFinite(el.duration) ? el.duration : 0)
    update()
    el.addEventListener('durationchange', update)
    return () => el.removeEventListener('durationchange', update)
  }, [video])

  const cue = hover ? frameAt(hover.seconds) : null
  // Sprite tiles (`#xywh`) are shown at their own size; single images are scaled to WIDTH.
  const width = cue?.xywh?.w ?? WIDTH

  return (
    <div
      data-testid="storyboard-seekbar"
      onClick={() => hover && video.current && (video.current.currentTime = hover.seconds)}
      onPointerLeave={() => setHover(null)}
      onPointerMove={(e) => {
        const box = e.currentTarget.getBoundingClientRect()
        const ratio = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width))
        setHover({ left: e.clientX - box.left, seconds: ratio * duration })
      }}
      role="presentation"
      style={{ background: '#333', cursor: 'pointer', height: 8, marginTop: 4, position: 'relative' }}
    >
      {cue && hover ? (
        <div
          data-testid="storyboard-preview"
          data-time={hover.seconds.toFixed(1)}
          style={{
            backgroundImage: `url("${cue.url}")`,
            backgroundPosition: cue.xywh ? `-${cue.xywh.x}px -${cue.xywh.y}px` : 'center',
            backgroundRepeat: 'no-repeat',
            backgroundSize: cue.xywh ? 'auto' : 'cover',
            border: '2px solid #fff',
            bottom: 14,
            height: cue.xywh?.h ?? 90,
            left: Math.max(0, hover.left - width / 2),
            pointerEvents: 'none',
            position: 'absolute',
            width,
          }}
        />
      ) : null}
    </div>
  )
}
