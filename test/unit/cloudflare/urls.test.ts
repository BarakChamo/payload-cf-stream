import { describe, expect, it } from 'vitest'

import {
  animatedThumbnailUrl,
  buildPlaybackUrls,
  captionsVttUrl,
  downloadUrl,
  extractCustomerCode,
  iframeUrl,
  streamBaseUrl,
  thumbnailUrl,
} from '../../../src/providers/cloudflare/urls.js'

const code = 'f33zs165nr7gyfy4'
const base = `https://customer-${code}.cloudflarestream.com`

describe('streamBaseUrl', () => {
  it('accepts a bare code, a customer- prefixed code, a host or a full URL', () => {
    expect(streamBaseUrl(code)).toBe(base)
    expect(streamBaseUrl(`customer-${code}`)).toBe(base)
    expect(streamBaseUrl(`customer-${code}.cloudflarestream.com`)).toBe(base)
    expect(streamBaseUrl(`${base}/`)).toBe(base)
    expect(streamBaseUrl('http://localhost:4567')).toBe('http://localhost:4567')
  })

  it('throws without a code', () => {
    expect(() => streamBaseUrl('  ')).toThrow(/customer code/)
  })
})

describe('playback URLs', () => {
  it('builds the standard set', () => {
    expect(buildPlaybackUrls(code, 'uid1')).toEqual({
      dash: `${base}/uid1/manifest/video.mpd`,
      hls: `${base}/uid1/manifest/video.m3u8`,
      iframe: `${base}/uid1/iframe`,
      thumbnail: `${base}/uid1/thumbnails/thumbnail.jpg`,
      watch: `${base}/uid1/watch`,
    })
  })

  it('adds thumbnail and iframe options', () => {
    expect(thumbnailUrl(code, 'u', { fit: 'crop', height: 270, time: 5, width: 480 })).toBe(
      `${base}/u/thumbnails/thumbnail.jpg?fit=crop&height=270&time=5s&width=480`,
    )
    expect(animatedThumbnailUrl(code, 'u', { duration: '4s', fps: 8, time: '1m' })).toBe(
      `${base}/u/thumbnails/thumbnail.gif?duration=4s&fps=8&time=1m`,
    )
    expect(iframeUrl(code, 'u', { autoplay: true, controls: false, muted: true, preload: 'none', startTime: 3 })).toBe(
      `${base}/u/iframe?autoplay=true&controls=false&muted=true&preload=none&startTime=3s`,
    )
    expect(iframeUrl(code, 'u', { loop: false, poster: 'https://x/y.jpg' })).toBe(
      `${base}/u/iframe?poster=https%3A%2F%2Fx%2Fy.jpg`,
    )
  })

  it('builds download and captions URLs', () => {
    expect(downloadUrl(code, 'u')).toBe(`${base}/u/downloads/default.mp4`)
    expect(downloadUrl(code, 'u', { filename: 'a'.repeat(200), type: 'audio' })).toBe(
      `${base}/u/downloads/audio.m4a?filename=${'a'.repeat(120)}`,
    )
    expect(captionsVttUrl(code, 'u', 'en')).toBe(`${base}/u/captions/en`)
  })

  it('accepts JWT tokens in place of the uid', () => {
    const token = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.c2ln-_'
    expect(buildPlaybackUrls(code, token).hls).toBe(`${base}/${token}/manifest/video.m3u8`)
  })

  it('rejects ids that could alter the path', () => {
    expect(() => buildPlaybackUrls(code, '../x')).toThrow(/Invalid/)
    expect(() => buildPlaybackUrls(code, '')).toThrow(/Invalid/)
    expect(() => buildPlaybackUrls(code, 'a?b')).toThrow(/Invalid/)
  })
})

describe('extractCustomerCode', () => {
  it('reads the code out of Stream delivery URLs', () => {
    expect(extractCustomerCode(`${base}/uid/manifest/video.m3u8`)).toBe(code)
    expect(extractCustomerCode('https://videodelivery.net/uid/manifest/video.m3u8')).toBeNull()
    expect(extractCustomerCode(undefined)).toBeNull()
  })
})
