import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { setupTestPayload, type TestContext } from '../helpers/payload.js'

let ctx: TestContext
beforeAll(async () => {
  ctx = await setupTestPayload()
})
afterAll(async () => {
  await ctx?.cleanup()
})

describe('smoke', () => {
  it('boots with the plugin collection and endpoints', async () => {
    expect(ctx.payload.collections['cf-stream-videos']).toBeDefined()
    const res = await ctx.api('POST', '/cf-stream-videos/upload', { as: 'admin', body: { filename: 'a.mp4', size: 1000 } })
    const body = await res.json()
    expect(res.status, JSON.stringify(body)).toBe(201)
    expect(body.method).toBe('post')
  })
})
