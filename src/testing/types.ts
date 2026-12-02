import type { VideoStatus } from '../core/status.js'

/** Options every fake provider server accepts. */
export type FakeServerOptions = {
  /** Move uploaded videos through processing to ready automatically. Default true. */
  autoProcess?: boolean
  /**
   * Directory with a real HLS rendition (master playlist `video.m3u8` plus its media playlist and
   * segments, e.g. this package's `test/fixtures/hls`) to serve for every ready video, so real players
   * such as hls.js can load and play media. Default: a minimal stub manifest.
   */
  hlsFixtureDir?: string
  /** Port to listen on. Default: a random free port. */
  port?: number
  /** Delay before a processed video becomes ready, in ms. Default 300. */
  processingDelayMs?: number
  /**
   * Public base URL used in the URLs the fake hands out (upload URLs, playback…), e.g. when it sits
   * behind a local proxy such as portless. Default: `http://127.0.0.1:<port>`.
   */
  publicUrl?: string
}

export type FakeRequestLog = { method: string; path: string }

/** A provider asset created directly in a fake (bypassing uploads). */
export type FakeAssetInput = {
  /** ISO timestamp, for listing order. */
  createdAt?: string
  creator?: string
  signedPlayback?: boolean
  /** Default `ready`. */
  status?: VideoStatus
  title?: string
}

/**
 * The common shape of every in-process fake provider, so provider-neutral tests can drive any of them.
 * Each fake also has provider-specific helpers (e.g. `FakeCloudflareStream.videos`).
 *
 * Every fake also answers `POST /__fake/assets/:assetId/status` with `{ status, error?: { code, message } }`
 * (404 for unknown assets), so tests in another process (E2E) can drive `setStatus` over HTTP.
 */
export interface FakeProviderServer<TProviderOptions extends object = Record<string, unknown>> {
  /** Creates an asset directly. `playbackId` is set for providers that separate it from the asset id (Mux). */
  addAsset(input?: FakeAssetInput): { assetId: string; playbackId?: string }
  /** Ids of every asset the fake holds. */
  assetIds(): string[]
  /** A signed webhook for an asset's current state, as the provider would send it. */
  buildWebhook(assetId: string, secret: string): { body: string; headers: Record<string, string> }
  hasAsset(assetId: string): boolean
  /** Provider options that make the provider sign playback URLs locally, with a key this fake accepts. */
  localSigningOptions(): Partial<TProviderOptions>
  /** Provider id these fakes stand in for, e.g. `cloudflare`. */
  readonly provider: string
  /** Options to pass to the provider factory so it talks to this fake. */
  readonly providerOptions: TProviderOptions
  /** Deletes an asset as if it vanished at the provider. */
  removeAsset(assetId: string): void
  /** Every request received (for assertions). */
  readonly requests: FakeRequestLog[]
  /** Clears all state. */
  reset(): void
  /**
   * Simulates the browser finishing an upload created with `createDirectUpload`: the provider now has
   * the file (and, for two-step providers such as Mux, an asset). Resolves the asset id.
   */
  simulateUpload(ref: { assetId?: null | string; uploadId?: null | string }): { assetId: string }
  /** Forces an asset into a neutral status (optionally with an error). */
  setStatus(assetId: string, status: VideoStatus, error?: { code: string; message: string }): void
  start(): Promise<this>
  stop(): Promise<void>
  /** Base URL of the running server. */
  readonly url: string
  /** Provider options that enable webhooks with `secret`. */
  webhookOptions(secret: string): Partial<TProviderOptions>
}
