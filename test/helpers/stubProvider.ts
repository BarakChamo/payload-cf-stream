/**
 * A minimal in-memory VideoProvider for tests of the core: registry validation, capability gating,
 * webhook routing, provider endpoints and the two-step (upload → asset) flow that Mux uses.
 * No network; assets live in a Map.
 */
import type {
  AssetPatch,
  DirectUpload,
  NeutralAsset,
  PlaybackOptions,
  PlaybackResult,
  ProviderCapabilities,
  ProviderEndpoint,
  ProviderRef,
  ProviderWebhook,
  StoredAsset,
  UploadInput,
  VideoProvider,
} from '../../src/core/provider.js'
import type { VideoStatus } from '../../src/core/status.js'

export const STUB_CAPABILITIES: ProviderCapabilities = {
  adoptExisting: false,
  allowedOrigins: false,
  captions: false,
  dash: false,
  downloads: false,
  importFromUrl: false,
  progress: false,
  serverUpload: false,
  signedPlayback: 'video',
  thumbnailTime: false,
  uploadProtocols: ['put-chunked'],
  webhooks: true,
}

export class StubProvider implements VideoProvider {
  readonly assets = new Map<string, NeutralAsset>()
  readonly calls: string[] = []
  readonly capabilities: ProviderCapabilities
  readonly endpoints: ProviderEndpoint[]
  readonly id: string
  readonly label: string
  readonly uploads = new Map<string, { assetId?: string; title: string }>()
  readonly webhook?: ProviderWebhook
  private counter = 0

  constructor({ id = 'stub', webhookSecret }: { id?: string; webhookSecret?: string } = {}) {
    this.id = id
    this.label = `Stub (${id})`
    this.capabilities = STUB_CAPABILITIES
    this.endpoints = [{ handler: async () => Response.json({ pong: this.id }), method: 'get', path: '/ping' }]
    if (webhookSecret) {
      this.webhook = {
        handle: async ({ headers, rawBody }) => {
          if (headers.get('x-stub-signature') !== webhookSecret) {
            return { ok: false, reason: 'bad signature', status: 401 }
          }
          const body = JSON.parse(rawBody) as { assetId?: string; eventId?: string; uploadId?: string }
          return { events: [{ eventId: body.eventId, ref: { assetId: body.assetId, uploadId: body.uploadId } }], ok: true }
        },
      }
    }
  }

  private next(prefix: string): string {
    this.counter++
    return `${prefix}_${this.id}_${this.counter}`
  }

  async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
    this.calls.push('createDirectUpload')
    const uploadId = this.next('up')
    this.uploads.set(uploadId, { title: input.title })
    return { chunkSize: 256 * 1024, protocol: 'put-chunked', ref: { uploadId }, url: `https://stub.invalid/upload/${uploadId}` }
  }

  /** The file arrived: the upload becomes an asset (processing). */
  completeUpload(uploadId: string): string {
    const upload = this.uploads.get(uploadId)!
    const assetId = this.next('asset')
    upload.assetId = assetId
    this.assets.set(assetId, { assetId, readyToStream: false, status: 'processing', title: upload.title })
    return assetId
  }

  setStatus(assetId: string, status: VideoStatus): void {
    const asset = this.assets.get(assetId)!
    this.assets.set(assetId, { ...asset, duration: 12, readyToStream: status === 'ready', status })
  }

  async resolveUpload(uploadId: string): Promise<null | ProviderRef> {
    this.calls.push('resolveUpload')
    const upload = this.uploads.get(uploadId)
    return upload ? { assetId: upload.assetId ?? null, uploadId } : null
  }

  async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
    this.calls.push('getAsset')
    return (ref.assetId && this.assets.get(ref.assetId)) || null
  }

  async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
    this.calls.push('updateAsset')
    const asset = this.assets.get(ref.assetId ?? '')
    if (!asset) {
      throw Object.assign(new Error('not found'), { status: 404 })
    }
    const next = { ...asset, ...(patch.signedPlayback !== undefined ? { signedPlayback: patch.signedPlayback } : {}), title: patch.title ?? asset.title }
    this.assets.set(asset.assetId, next)
    return next
  }

  async deleteAsset(ref: ProviderRef): Promise<void> {
    this.calls.push('deleteAsset')
    this.assets.delete(ref.assetId ?? '')
  }

  async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
    const base = `https://stub.invalid/${this.id}`
    const urls = (id: string) => ({ hls: `${base}/${id}.m3u8`, iframe: `${base}/embed/${id}`, thumbnail: `${base}/${id}.jpg` })
    if (!asset.signedPlayback) {
      return { signed: false, urls: urls(asset.assetId) }
    }
    if (!options.sign) {
      return { signed: false, urls: null }
    }
    const token = `tok-${asset.assetId}-${options.expiresIn}`
    return { expiresAt: new Date(Date.now() + options.expiresIn * 1000).toISOString(), signed: true, token, urls: urls(token) }
  }
}
