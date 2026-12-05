import { isRecord } from '../utils/guards.js'
import { UnsupportedFeatureError } from './errors.js'
import type { VideoProvider } from './provider.js'

const PKG = 'payload-video-streaming'

const fail = (message: string): never => {
	throw new Error(`[${PKG}] ${message}`)
}

/**
 * @description The provider object, its id and its upload protocols (providers may come from plain
 * JS).
 */
const validateShape = (provider: VideoProvider): void => {
	if (!isRecord(provider)) {
		fail('every entry in `providers` must be a provider, e.g. `cloudflareStream({ … })`')
	}
	const id = provider.id
	if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-_]*$/iu.test(id)) {
		fail(`invalid provider id "${id}" (letters, digits, "-" and "_" only)`)
	}
	const caps = provider.capabilities
	if (
		!isRecord(caps) ||
		!Array.isArray(caps.uploadProtocols) ||
		caps.uploadProtocols.length === 0
	) {
		fail(
			`provider "${id}" must declare at least one upload protocol in \`capabilities.uploadProtocols\``,
		)
	}
}

/** @description Each optional feature is declared in `capabilities` exactly when it's implemented. */
const validatePairs = (provider: VideoProvider): void => {
	const { capabilities: caps, id } = provider
	const pairs: [string, boolean, boolean][] = [
		['importFromUrl', caps.importFromUrl, typeof provider.importFromUrl === 'function'],
		['serverUpload', caps.serverUpload, typeof provider.uploadFile === 'function'],
		['adoptExisting', caps.adoptExisting, typeof provider.listAssets === 'function'],
		['captions', Boolean(caps.captions), Boolean(provider.captions)],
		['audioTracks', Boolean(caps.audioTracks), Boolean(provider.audioTracks)],
		[
			'downloads (managed per video)',
			caps.downloads !== false && caps.downloads.managed === 'video',
			Boolean(provider.downloads),
		],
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
}

/**
 * @description Capability details (caption upload/generate, audio track edits, library stats) match
 * the methods.
 */
const validateDetails = (provider: VideoProvider): void => {
	const { capabilities: caps, id } = provider
	const { captions } = caps
	if (captions !== false && captions.upload !== (typeof provider.captions?.upload === 'function')) {
		fail(`provider "${id}": \`capabilities.captions.upload\` must match \`captions.upload\``)
	}
	if (
		captions !== false &&
		captions.generate !== (typeof provider.captions?.generate === 'function')
	) {
		fail(`provider "${id}": \`capabilities.captions.generate\` must match \`captions.generate\``)
	}
	const audio = caps.audioTracks
	if (
		audio !== undefined &&
		audio !== false &&
		(audio.rename || audio.setDefault) !== (typeof provider.audioTracks?.update === 'function')
	) {
		fail(
			`provider "${id}": \`audioTracks.update\` must exist exactly when \`capabilities.audioTracks\` allows \`rename\` or \`setDefault\``,
		)
	}
	const { stats } = caps
	if (
		stats !== undefined &&
		stats !== false &&
		stats.library !== (typeof provider.stats?.library === 'function')
	) {
		fail(`provider "${id}": \`capabilities.stats.library\` must match \`stats.library\``)
	}
}

/** @description Poster choices, generated storyboards and webhooks have what they need. */
const validateExtras = (provider: VideoProvider): void => {
	const { capabilities: caps, id } = provider
	if (caps.posterFrame === 'choices' && typeof provider.posterChoices !== 'function') {
		fail(
			`provider "${id}" declares \`posterFrame: 'choices'\` but does not implement \`posterChoices()\``,
		)
	}
	if (caps.storyboard === 'generated' && !provider.frameUrl && !provider.storyboardVtt) {
		fail(
			`provider "${id}" declares \`storyboard: 'generated'\` but has no \`frameUrl()\` or \`storyboardVtt()\``,
		)
	}
	if (provider.webhook && !caps.webhooks) {
		fail(`provider "${id}" has a webhook handler but does not declare the webhooks capability`)
	}
}

/** @description Checks that a provider's optional methods match the capabilities it declares. */
export const validateProvider = (provider: VideoProvider): void => {
	validateShape(provider)
	validatePairs(provider)
	validateDetails(provider)
	validateExtras(provider)
}

/** @description The configured providers, looked up by id. */
export class ProviderRegistry {
	public readonly defaultId: string
	private readonly byId: Map<string, VideoProvider>

	public constructor(providers: VideoProvider[], defaultProvider?: string) {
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
			fail(
				`\`defaultProvider\` is "${defaultProvider}", but no provider with that id is configured (${this.list() || 'none'})`,
			)
		}
		this.defaultId = defaultProvider ?? providers[0]?.id ?? ''
	}

	public get all(): VideoProvider[] {
		return [...this.byId.values()]
	}

	public get size(): number {
		return this.byId.size
	}

	/**
	 * @description The provider for an id (default: `defaultProvider`). Throws a 501-style error when
	 * it isn't configured.
	 */
	public get(id?: null | string): VideoProvider {
		const key = id === undefined || id === null || id === '' ? this.defaultId : id
		const provider = this.byId.get(key)
		if (provider === undefined) {
			throw Object.assign(
				new Error(
					key === ''
						? 'No video provider is configured.'
						: `The video provider "${key}" is not configured. Add it to \`providers\` (configured: ${this.list() || 'none'}).`,
				),
				{ status: 501 },
			)
		}
		return provider
	}

	public has(id: string): boolean {
		return this.byId.has(id)
	}

	/** @description Throws UnsupportedFeatureError (HTTP 501) unless `check` passes. */
	// oxlint-disable-next-line eslint/class-methods-use-this -- public API: callers use `registry.require(...)`
	public require(provider: VideoProvider, feature: string, check: boolean): void {
		if (!check) {
			throw new UnsupportedFeatureError(provider.label || provider.id, feature)
		}
	}

	private list(): string {
		return [...this.byId.keys()].map((k) => `"${k}"`).join(', ')
	}
}
