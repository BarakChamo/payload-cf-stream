import { describe, expect, it } from 'vitest'

import type { VideoPlayback } from '../../src/types.js'

import {
  blockPlayerOptions,
  getVideoSource,
  isVideoSourceExpired,
  videoAspectRatio,
  videoIframeSrc,
  videoDocId,
} from '../../src/frontend/source.js'

const base = 'https://customer-abc.cloudflarestream.com'
const playback = (id = 'uid1', extra: Partial<VideoPlayback> = {}): VideoPlayback => ({
  assetId: 'uid1',
  provider: 'cloudflare',
  readyToStream: true,
  signed: false,
  signedPlayback: false,
  status: 'ready',
  urls: {
    dash: `${base}/${id}/manifest/video.mpd`,
    hls: `${base}/${id}/manifest/video.m3u8`,
    iframe: `${base}/${id}/iframe`,
    thumbnail: `${base}/${id}/thumbnails/thumbnail.jpg`,
    watch: `${base}/${id}/watch`,
  },
  ...extra,
})

describe('getVideoSource', () => {
  it('builds a source from a populated video document', () => {
    const source = getVideoSource({
      captions: [{ generated: true, label: 'English (auto-generated)', language: 'en' }, { language: 'de' }, { label: 'x' }],
      duration: 12.5,
      height: 720,
      id: 7,
      playback: playback(),
      title: 'Intro',
      width: 1280,
    })
    expect(source).toEqual({
      assetId: 'uid1',
      captions: [
        { generated: true, label: 'English (auto-generated)', language: 'en' },
        { label: 'de', language: 'de' },
      ],
      dash: `${base}/uid1/manifest/video.mpd`,
      duration: 12.5,
      hls: `${base}/uid1/manifest/video.m3u8`,
      height: 720,
      id: 7,
      iframe: `${base}/uid1/iframe`,
      poster: `${base}/uid1/thumbnails/thumbnail.jpg`,
      provider: 'cloudflare',
      ready: true,
      signed: false,
      thumbnail: `${base}/uid1/thumbnails/thumbnail.jpg`,
      title: 'Intro',
      watch: `${base}/uid1/watch`,
      width: 1280,
    })
  })

  it('accepts the playback field or the playback endpoint response on its own', () => {
    const source = getVideoSource(playback('tok', { expiresAt: '2030-01-01T00:00:00.000Z', signed: true }))
    expect(source).toMatchObject({ captions: [], expiresAt: '2030-01-01T00:00:00.000Z', hls: `${base}/tok/manifest/video.m3u8`, signed: true })
    expect(source).not.toHaveProperty('id')
  })

  it('returns null without playback URLs', () => {
    expect(getVideoSource(null)).toBeNull()
    expect(getVideoSource('42')).toBeNull()
    expect(getVideoSource(42)).toBeNull()
    expect(getVideoSource({ id: 1, title: 'no playback' })).toBeNull()
    expect(getVideoSource({ id: 1, playback: null })).toBeNull()
    expect(getVideoSource({ id: 1, playback: playback('x', { signedPlayback: true, urls: null }) })).toBeNull()
  })

  it('marks videos that are still processing', () => {
    expect(getVideoSource({ playback: playback('uid1', { readyToStream: false, status: 'processing' }) })?.ready).toBe(false)
  })
})

describe('optional URLs', () => {
  it('omits dash and watch when the provider has none', () => {
    const { dash: _dash, watch: _watch, ...urls } = playback().urls!
    const source = getVideoSource({ playback: { ...playback(), provider: 'mux', urls } })!
    expect(source).toMatchObject({ hls: urls.hls, provider: 'mux' })
    expect(source).not.toHaveProperty('dash')
    expect(source).not.toHaveProperty('watch')
  })
})

describe('videoDocId', () => {
  it('reads ids from relationship values', () => {
    expect(videoDocId('abc')).toBe('abc')
    expect(videoDocId(5)).toBe(5)
    expect(videoDocId({ id: 9, title: 't' })).toBe(9)
    expect(videoDocId(null)).toBeNull()
    expect(videoDocId({ title: 'no id' })).toBeNull()
  })
})

describe('isVideoSourceExpired', () => {
  const source = getVideoSource(playback())!
  it('never expires unsigned sources', () => {
    expect(isVideoSourceExpired(source)).toBe(false)
  })
  it('expires a margin before the token does', () => {
    const now = Date.parse('2030-01-01T00:00:00Z')
    const at = (s: number) => ({ ...source, expiresAt: new Date(now + s * 1000).toISOString() })
    expect(isVideoSourceExpired(at(3600), 60, now)).toBe(false)
    expect(isVideoSourceExpired(at(30), 60, now)).toBe(true)
    expect(isVideoSourceExpired(at(30), 0, now)).toBe(false)
    expect(isVideoSourceExpired(at(-1), 0, now)).toBe(true)
  })
})

describe('videoIframeSrc', () => {
  const source = getVideoSource(playback())!
  it('returns the plain iframe URL without options', () => {
    expect(videoIframeSrc(source)).toBe(`${base}/uid1/iframe`)
  })
  it('applies player options', () => {
    const url = new URL(
      videoIframeSrc(source, {
        controls: false,
        defaultTextTrack: 'en',
        loop: true,
        poster: 'https://example.com/p.jpg',
        preload: 'metadata',
        startTime: 12,
      }),
    )
    expect(Object.fromEntries(url.searchParams)).toEqual({
      controls: 'false',
      defaultTextTrack: 'en',
      loop: 'true',
      poster: 'https://example.com/p.jpg',
      preload: 'metadata',
      startTime: '12s',
    })
  })
  it('always mutes autoplay, which browsers otherwise block', () => {
    expect(new URL(videoIframeSrc(source, { autoplay: true })).searchParams.get('muted')).toBe('true')
    expect(new URL(videoIframeSrc(source, { autoplay: true, muted: false })).searchParams.get('muted')).toBe('true')
    expect(new URL(videoIframeSrc(source, { muted: true })).searchParams.get('muted')).toBe('true')
  })
})

describe('videoAspectRatio', () => {
  const source = getVideoSource({ height: 1920, playback: playback(), width: 1080 })!
  it('prefers the option, then the video, then 16 / 9', () => {
    expect(videoAspectRatio(source, { aspectRatio: '4 / 3' })).toBe('4 / 3')
    expect(videoAspectRatio(source, { aspectRatio: 'auto' })).toBe('1080 / 1920')
    expect(videoAspectRatio(getVideoSource({ playback: playback() }))).toBe('16 / 9')
    expect(videoAspectRatio(null)).toBe('16 / 9')
  })
})

describe('blockPlayerOptions', () => {
  it('reads the settings stored on a video block', () => {
    expect(
      blockPlayerOptions({
        aspectRatio: 'portrait',
        autoplay: true,
        blockType: 'video',
        controls: false,
        defaultTextTrack: 'fr',
        loop: false,
        muted: true,
        preload: 'none',
        startTime: 5,
        video: 1,
      }),
    ).toEqual({ aspectRatio: '9 / 16', autoplay: true, controls: false, defaultTextTrack: 'fr', loop: false, muted: true, preload: 'none', startTime: 5 })
  })
  it('ignores missing, empty and invalid values', () => {
    expect(blockPlayerOptions({ aspectRatio: '', autoplay: null, defaultTextTrack: '', preload: 'eager', startTime: 0 })).toEqual({})
    expect(blockPlayerOptions({ aspectRatio: '21 / 9' })).toEqual({ aspectRatio: '21 / 9' })
    expect(blockPlayerOptions(null)).toEqual({})
  })
})
