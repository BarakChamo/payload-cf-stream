import type { VideoProvider } from './provider.js'

import { UnsupportedFeatureError } from './errors.js'

const PKG = 'payload-video-streaming'

const fail = (message: string): never => {
  throw new Error(`[${PKG}] ${message}`)
}

/** Checks that a provider's optional methods match the capabilities it declares. */
export const validateProvider = (provider: VideoProvider): void => {
  if (!provider || typeof provider !== 'object') {
    fail('every entry in `providers` must be a provider, e.g. `cloudflareStream({ … })`')
  }
  const id = provider.id
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/i.test(id)) {
    fail(`invalid provider id "${String(id)}" (letters, digits, "-" and "_" only)`)
  }
  const caps = provider.capabilities
  if (!caps || !Array.isArray(caps.uploadProtocols) || caps.uploadProtocols.length === 0) {
    fail(`provider "${id}" must declare at least one upload protocol in \`capabilities.uploadProtocols\``)
  }
  const pairs: [string, boolean, boolean][] = [
    ['importFromUrl', caps.importFromUrl, typeof provider.importFromUrl === 'function'],
    ['serverUpload', caps.serverUpload, typeof provider.uploadFile === 'function'],
    ['adoptExisting', caps.adoptExisting, typeof provider.listAssets === 'function'],
    ['captions', Boolean(caps.captions), Boolean(provider.captions)],
    ['audioTracks', Boolean(caps.audioTracks), Boolean(provider.audioTracks)],
    ['downloads (managed per video)', caps.downloads !== false && caps.downloads.managed === 'video', Boolean(provider.downloads)],
    ['stats', Boolean(caps.stats), Boolean(provider.stats)],
    ['watermark profiles', caps.watermarks === 'profiles', Boolean(provider.watermarks)],
  ]
  for (const [name, declared, implemented] of pairs) {
    if (declared !== implemented) {
      fail(
        `provider "${id}" ${declared ? 'declares' : 'does not declare'} the ${name} capability but ${implemented ? 'implements' : 'does not implement'} it`,
      )
    }
  }
  if (caps.captions && caps.captions.upload !== (typeof provider.captions?.upload === 'function')) {
    fail(`provider "${id}": \`capabilities.captions.upload\` must match \`captions.upload\``)
  }
  if (caps.captions && caps.captions.generate !== (typeof provider.captions?.generate === 'function')) {
    fail(`provider "${id}": \`capabilities.captions.generate\` must match \`captions.generate\``)
  }
  const audio = caps.audioTracks
  if (audio && (audio.rename || audio.setDefault) !== (typeof provider.audioTracks?.update === 'function')) {
    fail(`provider "${id}": \`audioTracks.update\` must exist exactly when \`capabilities.audioTracks\` allows \`rename\` or \`setDefault\``)
  }
  if (caps.stats && caps.stats.library !== (typeof provider.stats?.library === 'function')) {
    fail(`provider "${id}": \`capabilities.stats.library\` must match \`stats.library\``)
  }
  if (caps.posterFrame === 'choices' && typeof provider.posterChoices !== 'function') {
    fail(`provider "${id}" declares \`posterFrame: 'choices'\` but does not implement \`posterChoices()\``)
  }
  if (caps.storyboard === 'generated' && !provider.frameUrl && !provider.storyboardVtt) {
    fail(`provider "${id}" declares \`storyboard: 'generated'\` but has no \`frameUrl()\` or \`storyboardVtt()\``)
  }
  if (provider.webhook && !caps.webhooks) {
    fail(`provider "${id}" has a webhook handler but does not declare the webhooks capability`)
  }
}

/** The configured providers, looked up by id. */
export class ProviderRegistry {
  readonly defaultId: string
  private readonly byId: Map<string, VideoProvider>

  constructor(providers: VideoProvider[], defaultProvider?: string) {
    this.byId = new Map()
    for (const provider of providers) {
      validateProvider(provider)
      if (this.byId.has(provider.id)) {
        fail(
          `two providers use the id "${provider.id}". Give one of them another \`id\`, e.g. \`cloudflareStream({ id: 'cloudflare-eu', … })\``,
        )
      }
      this.byId.set(provider.id, provider)
    }
    if (defaultProvider !== undefined && !this.byId.has(defaultProvider)) {
      fail(`\`defaultProvider\` is "${defaultProvider}", but no provider with that id is configured (${this.list() || 'none'})`)
    }
    this.defaultId = defaultProvider ?? providers[0]?.id ?? ''
  }

  get all(): VideoProvider[] {
    return [...this.byId.values()]
  }

  get size(): number {
    return this.byId.size
  }

  /** The provider for an id (default: `defaultProvider`). Throws a 501-style error when it isn't configured. */
  get(id?: null | string): VideoProvider {
    const key = id || this.defaultId
    const provider = this.byId.get(key)
    if (!provider) {
      throw Object.assign(
        new Error(
          key
            ? `The video provider "${key}" is not configured. Add it to \`providers\` (configured: ${this.list() || 'none'}).`
            : 'No video provider is configured.',
        ),
        { status: 501 },
      )
    }
    return provider
  }

  has(id: string): boolean {
    return this.byId.has(id)
  }

  /** Throws UnsupportedFeatureError (HTTP 501) unless `check` passes. */
  require(provider: VideoProvider, feature: string, check: boolean): void {
    if (!check) {
      throw new UnsupportedFeatureError(provider.label || provider.id, feature)
    }
  }

  private list(): string {
    return [...this.byId.keys()].map((k) => `"${k}"`).join(', ')
  }
}
