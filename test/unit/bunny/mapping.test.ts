import { describe, expect, it } from 'vitest'

import type { BunnyVideo } from '../../../src/providers/bunny/types.js'

import {
  BUNNY_API_STATUS_MAP,
  BUNNY_WEBHOOK_STATUS_MAP,
  bunnyApiStatus,
  bunnyError,
  bunnyWebhookStatus,
  captionToNeutral,
  mp4FallbackFile,
  NEUTRAL_TO_BUNNY_WEBHOOK_STATUS,
  toMetaTags,
  videoToAsset,
} from '../../../src/providers/bunny/mapping.js'
import { BUNNY_VIDEO_STATUS, BUNNY_WEBHOOK_STATUS } from '../../../src/providers/bunny/types.js'

const video = (overrides: Partial<BunnyVideo> = {}): BunnyVideo => ({
  dateUploaded: '2025-01-02T03:04:05',
  encodeProgress: 0,
  guid: 'g1',
  hasMP4Fallback: false,
  height: 0,
  length: 0,
  status: BUNNY_VIDEO_STATUS.Created,
  storageSize: 0,
  title: 'Clip',
  videoLibraryId: 1,
  width: 0,
  ...overrides,
})

describe('status tables', () => {
  it('maps every API status (0–8)', () => {
    expect(BUNNY_API_STATUS_MAP).toEqual({
      0: 'waiting',
      1: 'queued',
      2: 'processing',
      3: 'processing',
      4: 'ready',
      5: 'error',
      6: 'error',
      7: 'processing',
      8: 'processing',
    })
    expect(bunnyApiStatus(99)).toBe('queued')
    expect(bunnyApiStatus(undefined)).toBe('queued')
  })

  it('maps webhook statuses, whose numbers differ from the API', () => {
    expect(BUNNY_WEBHOOK_STATUS_MAP).toEqual({ 0: 'queued', 1: 'processing', 2: 'processing', 3: 'ready', 4: 'ready', 5: 'error', 6: 'waiting', 7: 'queued', 8: 'error' })
    // Same number, different meaning: 3 is Transcoding in the API but Finished in a webhook.
    expect(bunnyApiStatus(3)).toBe('processing')
    expect(bunnyWebhookStatus(3)).toBe('ready')
    expect(bunnyApiStatus(4)).toBe('ready')
    expect(bunnyWebhookStatus(4)).toBe('ready')
    expect(bunnyApiStatus(6)).toBe('error')
    expect(bunnyWebhookStatus(6)).toBe('waiting')
    // Events that aren't about processing.
    for (const status of [9, 10, 11, 12, 13, 32, 33]) {
      expect(bunnyWebhookStatus(status)).toBeNull()
    }
    expect(BUNNY_WEBHOOK_STATUS.VideoDeleted).toBe(32)
  })

  it('round-trips the fake’s neutral → webhook table', () => {
    for (const [neutral, code] of Object.entries(NEUTRAL_TO_BUNNY_WEBHOOK_STATUS)) {
      expect(bunnyWebhookStatus(code)).toBe(neutral)
    }
  })
})

describe('videoToAsset', () => {
  it('maps a finished video', () => {
    const asset = videoToAsset(
      video({
        availableResolutions: '360p,720p',
        encodeProgress: 100,
        height: 720,
        length: 12,
        metaTags: [{ property: 'creator', value: 'u1' }],
        status: 4,
        storageSize: 2048,
        width: 1280,
      }),
      { signedPlayback: true },
    )
    expect(asset).toMatchObject({
      assetId: 'g1',
      createdAt: '2025-01-02T03:04:05.000Z',
      creator: 'u1',
      duration: 12,
      error: { code: null, message: null },
      height: 720,
      progress: 100,
      readyToStream: true,
      signedPlayback: true,
      size: 2048,
      status: 'ready',
      title: 'Clip',
      uploadedAt: '2025-01-02T03:04:05.000Z',
      width: 1280,
    })
    expect(asset.providerData).toMatchObject({ guid: 'g1' })
  })

  it('maps pending and processing videos (zeros are unknown, not values)', () => {
    expect(videoToAsset(video())).toMatchObject({ duration: null, readyToStream: false, signedPlayback: false, size: null, status: 'waiting', uploadedAt: null, width: null })
    expect(videoToAsset(video({ encodeProgress: 42, status: 3 }))).toMatchObject({ progress: 42, status: 'processing' })
  })

  it('reports errors from transcoding messages', () => {
    expect(bunnyError(video({ status: 5, transcodingMessages: [{ issueCode: 5, level: 3, message: 'Too long' }] }))).toEqual({
      code: 'VideoExceededMaxDuration',
      message: 'Too long',
    })
    // `Undefined` (0) carries no information: the context value is used.
    expect(bunnyError(video({ status: 5, transcodingMessages: [{ issueCode: 0, level: 3, message: 'Bad', value: 'ERR_X' }] }))).toEqual({
      code: 'ERR_X',
      message: 'Bad',
    })
    expect(bunnyError(video({ status: 6 }))).toEqual({ code: 'UploadFailed', message: null })
    expect(bunnyError(video({ status: 5 }))).toEqual({ code: 'Error', message: null })
    expect(bunnyError(video({ status: 4, transcodingMessages: [{ issueCode: 2, level: 2, message: 'warn' }] }))).toEqual({ code: null, message: null })
  })
})

describe('captions, meta tags and MP4 fallback', () => {
  it('marks -auto tracks as generated', () => {
    expect(captionToNeutral({ label: 'English', srclang: 'en' })).toEqual({ generated: false, label: 'English', language: 'en', status: 'ready' })
    expect(captionToNeutral({ srclang: 'en-auto' })).toMatchObject({ generated: true, language: 'en-auto' })
    expect(captionToNeutral({ label: 'x' })).toBeNull()
  })

  it('stores meta and the creator as meta tags', () => {
    expect(toMetaTags({ campaign: 'launch', count: 2, 'bad key': 'x', nothing: null }, 'u1')).toEqual([
      { property: 'campaign', value: 'launch' },
      { property: 'count', value: '2' },
      { property: 'creator', value: 'u1' },
    ])
    expect(toMetaTags(undefined)).toEqual([])
  })

  it('picks the best MP4 fallback rendition', () => {
    expect(mp4FallbackFile({ availableResolutions: '240p,360p,720p,1080p,1440p', height: 1440 })).toBe('play_1080p.mp4')
    expect(mp4FallbackFile({ availableResolutions: '240p,360p', height: 360 })).toBe('play_360p.mp4')
    expect(mp4FallbackFile({ availableResolutions: null, height: 0 })).toBe('play_720p.mp4')
    expect(mp4FallbackFile(null)).toBe('play_720p.mp4')
  })
})
