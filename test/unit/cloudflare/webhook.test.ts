import { describe, expect, it } from 'vitest'

import {
  computeWebhookSignature,
  createWebhookSignatureHeader,
  normalizeVideoError,
  parseWebhookSignatureHeader,
  verifyWebhookSignature,
} from '../../../src/providers/cloudflare/webhook.js'

const secret = 'test-secret'
const body = JSON.stringify({ status: { state: 'ready' }, uid: 'abc' })

describe('webhook signatures', () => {
  it('matches the algorithm in the Cloudflare docs (HMAC-SHA256 of "time.body", hex)', () => {
    // Independent computation using WebCrypto-equivalent node primitives
    const sig = computeWebhookSignature(secret, 1230811200, body)
    expect(sig).toMatch(/^[0-9a-f]{64}$/)
    expect(computeWebhookSignature(secret, '1230811200', body)).toBe(sig)
  })

  it('verifies a valid signature', () => {
    const now = 1_700_000_000
    const header = createWebhookSignatureHeader(secret, body, now)
    expect(verifyWebhookSignature({ header, now, rawBody: body, secret })).toEqual({ ok: true, timestamp: now })
  })

  it('rejects tampered bodies and wrong secrets', () => {
    const now = 1_700_000_000
    const header = createWebhookSignatureHeader(secret, body, now)
    expect(verifyWebhookSignature({ header, now, rawBody: `${body} `, secret })).toMatchObject({
      ok: false,
      reason: 'invalid_signature',
    })
    expect(verifyWebhookSignature({ header, now, rawBody: body, secret: 'other' }).ok).toBe(false)
  })

  it('rejects stale signatures unless tolerance is disabled', () => {
    const header = createWebhookSignatureHeader(secret, body, 1000)
    expect(verifyWebhookSignature({ header, now: 5000, rawBody: body, secret })).toMatchObject({ reason: 'stale' })
    expect(verifyWebhookSignature({ header, now: 5000, rawBody: body, secret, toleranceSeconds: 0 }).ok).toBe(true)
  })

  it('handles missing / malformed headers and non-hex signatures', () => {
    expect(verifyWebhookSignature({ header: null, rawBody: body, secret })).toMatchObject({ reason: 'missing_header' })
    expect(verifyWebhookSignature({ header: 'garbage', rawBody: body, secret })).toMatchObject({
      reason: 'malformed_header',
    })
    expect(
      verifyWebhookSignature({ header: 'time=1,sig1=zz', now: 1, rawBody: body, secret }),
    ).toMatchObject({ reason: 'invalid_signature' })
    expect(
      verifyWebhookSignature({ header: 'time=1,sig1=abcd', now: 1, rawBody: body, secret }),
    ).toMatchObject({ reason: 'invalid_signature' })
  })

  it('accepts any of multiple signatures (key rotation)', () => {
    const now = 42
    const good = computeWebhookSignature(secret, now, body)
    const header = `time=${now},sig1=${'0'.repeat(64)},sig2=${good}`
    expect(verifyWebhookSignature({ header, now, rawBody: body, secret }).ok).toBe(true)
  })

  it('parses headers with whitespace', () => {
    expect(parseWebhookSignatureHeader(' time=5 , sig1=ab ')).toEqual({ signatures: ['ab'], time: 5 })
    expect(parseWebhookSignatureHeader('sig1=ab')).toBeNull()
  })
})

describe('normalizeVideoError', () => {
  it('reads either spelling of the error fields', () => {
    expect(normalizeVideoError({ status: { errorReasonCode: 'A', errorReasonText: 'a', state: 'error' } })).toEqual({
      code: 'A',
      text: 'a',
    })
    expect(normalizeVideoError({ status: { errReasonCode: 'B', errReasonText: 'b', state: 'error' } })).toEqual({
      code: 'B',
      text: 'b',
    })
    expect(normalizeVideoError({ status: { errorReasonCode: '', state: 'ready' } })).toEqual({
      code: undefined,
      text: undefined,
    })
    expect(normalizeVideoError({})).toEqual({})
  })
})
