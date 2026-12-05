import type {
	AssetPatch,
	CaptionTrack,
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
	UploadResolution,
	VideoProvider,
} from '../../src/core/provider.js'
/**
 * @description A minimal in-memory VideoProvider for tests of the core: registry validation, capability gating,
 * webhook routing, provider endpoints and the two-step (upload → asset) flow that Mux uses.
 * No network; assets live in a Map.
 */
import type { ProviderStats, StatsQuery, VideoStats } from '../../src/core/stats.js'
import { fillSeries, statsBuckets } from '../../src/core/stats.js'
import type { VideoStatus } from '../../src/core/status.js'
import { defined } from './defined.js'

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

/** @description One view and one minute watched per bucket, for every query. */
const stubStats = (query: StatsQuery): VideoStats => {
	const series = fillSeries(
		query,
		new Map(statsBuckets(query).map((t) => [t, { views: 1, watchTimeSeconds: 60 }])),
		{ views: true, watchTime: true },
	)
	return {
		definitions: { views: 'Stub views', watchTime: 'Stub minutes' },
		from: query.from.toISOString(),
		granularity: query.granularity,
		series,
		to: query.to.toISOString(),
		totals: { views: series.length, watchTimeSeconds: series.length * 60 },
	}
}

const present = (value: null | string | undefined): value is string =>
	value !== undefined && value !== null && value !== ''

/** @description A string field of a parsed JSON body (anything else reads as absent). */
const stringField = (body: unknown, key: string): string | undefined => {
	if (typeof body !== 'object' || body === null) {
		return undefined
	}
	const value: unknown = Reflect.get(body, key)
	return typeof value === 'string' ? value : undefined
}

export class StubProvider implements VideoProvider {
	public readonly assets = new Map<string, NeutralAsset>()
	public readonly calls: string[] = []
	public readonly capabilities: ProviderCapabilities
	/** @description Caption tracks by asset id, with the URL each was published at (`captions: true`). */
	public readonly captionFiles = new Map<string, (CaptionTrack & { url: string })[]>()
	public readonly captions?: VideoProvider['captions']
	public readonly endpoints: ProviderEndpoint[]
	public readonly id: string
	public readonly label: string
	public readonly uploads = new Map<
		string,
		{ assetId?: string; error?: { code: string; message: string }; title: string }
	>()
	public readonly webhook?: ProviderWebhook
	private counter = 0

	/** @description With `stats: true`: one view and one minute watched per day, for every video. */
	public readonly stats?: ProviderStats

	public constructor({
		captions = false,
		id = 'stub',
		stats = false,
		webhookSecret,
	}: { captions?: boolean; id?: string; stats?: boolean; webhookSecret?: string } = {}) {
		this.id = id
		this.label = `Stub (${id})`
		this.capabilities = {
			...STUB_CAPABILITIES,
			...(captions ? { captions: { generate: false, upload: true } } : {}),
			...(stats
				? {
						stats: {
							granularities: ['day'],
							historyDays: 30,
							library: true,
							metrics: ['views', 'watchTime'],
						},
					}
				: {}),
		}
		if (stats) {
			this.stats = {
				library: async (query) => {
					this.calls.push('stats:library')
					return stubStats(query)
				},
				video: async (ref, query) => {
					this.calls.push(`stats:${ref.assetId}`)
					return stubStats(query)
				},
			}
		}
		if (captions) {
			// Like Mux: the provider fetches caption files from a URL the plugin publishes.
			this.captions = {
				list: async (ref) =>
					(this.captionFiles.get(ref.assetId ?? '') ?? []).map(({ url: _url, ...track }) => track),
				remove: async (ref, language) => {
					this.captionFiles.set(
						ref.assetId ?? '',
						(this.captionFiles.get(ref.assetId ?? '') ?? []).filter((c) => c.language !== language),
					)
				},
				upload: async (ref, language, _vtt, context) => {
					const track = { language, status: 'ready' as const, url: await context.publicUrl() }
					this.captionFiles.set(ref.assetId ?? '', [
						...(this.captionFiles.get(ref.assetId ?? '') ?? []).filter(
							(c) => c.language !== language,
						),
						track,
					])
					return { language, status: 'ready' }
				},
			}
		}
		this.endpoints = [
			{ handler: async () => Response.json({ pong: this.id }), method: 'get', path: '/ping' },
			{
				access: 'public',
				handler: async () => Response.json({ pong: this.id }),
				method: 'get',
				path: '/public-ping',
			},
			{
				access: 'read',
				handler: async () => Response.json({ pong: this.id }),
				method: 'get',
				path: '/read-ping',
			},
		]
		if (webhookSecret !== undefined && webhookSecret !== '') {
			this.webhook = {
				handle: async ({ headers, rawBody }) => {
					if (headers.get('x-stub-signature') !== webhookSecret) {
						return { ok: false, reason: 'bad signature', status: 401 }
					}
					const body: unknown = JSON.parse(rawBody)
					return {
						events: [
							{
								eventId: stringField(body, 'eventId'),
								ref: {
									assetId: stringField(body, 'assetId'),
									uploadId: stringField(body, 'uploadId'),
								},
							},
						],
						ok: true,
					}
				},
			}
		}
	}

	private next(prefix: string): string {
		this.counter += 1
		return `${prefix}_${this.id}_${this.counter}`
	}

	public async createDirectUpload(input: UploadInput): Promise<DirectUpload> {
		this.calls.push('createDirectUpload')
		const uploadId = this.next('up')
		this.uploads.set(uploadId, { title: input.title })
		return {
			chunkSize: 256 * 1024,
			protocol: 'put-chunked',
			ref: { uploadId },
			url: `https://stub.invalid/upload/${uploadId}`,
		}
	}

	/** @description The file arrived: the upload becomes an asset (processing). */
	public completeUpload(uploadId: string): string {
		const upload = defined(this.uploads.get(uploadId), `upload ${uploadId}`)
		const assetId = this.next('asset')
		upload.assetId = assetId
		this.assets.set(assetId, {
			assetId,
			readyToStream: false,
			status: 'processing',
			title: upload.title,
		})
		return assetId
	}

	public setStatus(assetId: string, status: VideoStatus): void {
		const asset = defined(this.assets.get(assetId), `asset ${assetId}`)
		this.assets.set(assetId, { ...asset, duration: 12, readyToStream: status === 'ready', status })
	}

	public async resolveUpload(uploadId: string): Promise<null | UploadResolution> {
		this.calls.push('resolveUpload')
		const upload = this.uploads.get(uploadId)
		if (!upload) {
			return null
		}
		return upload.error
			? { error: upload.error, uploadId }
			: { assetId: upload.assetId ?? null, uploadId }
	}

	/** @description Makes the next `getAsset` throw, like a provider outage. */
	public failNextGetAsset = false

	public async getAsset(ref: ProviderRef): Promise<NeutralAsset | null> {
		this.calls.push('getAsset')
		if (this.failNextGetAsset) {
			this.failNextGetAsset = false
			throw Object.assign(new Error('provider unavailable'), { status: 503 })
		}
		return present(ref.assetId) ? (this.assets.get(ref.assetId) ?? null) : null
	}

	public async updateAsset(ref: ProviderRef, patch: AssetPatch): Promise<NeutralAsset | null> {
		this.calls.push('updateAsset')
		const asset = this.assets.get(ref.assetId ?? '')
		if (!asset) {
			throw Object.assign(new Error('not found'), { status: 404 })
		}
		const signing =
			patch.signedPlayback !== undefined && patch.signedPlayback !== Boolean(asset.signedPlayback)
		const next = {
			...asset,
			// Like Mux: switching signed playback hands out a new playback id.
			...(signing ? { playbackId: this.next('pb'), signedPlayback: patch.signedPlayback } : {}),
			title: patch.title ?? asset.title,
		}
		this.assets.set(asset.assetId, next)
		return next
	}

	public async deleteAsset(ref: ProviderRef): Promise<void> {
		this.calls.push(present(ref.assetId) ? 'deleteAsset' : `cancelUpload:${String(ref.uploadId)}`)
		this.assets.delete(ref.assetId ?? '')
		if (!present(ref.assetId) && present(ref.uploadId)) {
			this.uploads.delete(ref.uploadId)
		}
	}

	public async playback(asset: StoredAsset, options: PlaybackOptions): Promise<PlaybackResult> {
		const base = `https://stub.invalid/${this.id}`
		const urls = (id: string) => ({
			hls: `${base}/${id}.m3u8`,
			iframe: `${base}/embed/${id}`,
			thumbnail: `${base}/${id}.jpg`,
		})
		if (!asset.signedPlayback) {
			return { signed: false, urls: urls(asset.assetId) }
		}
		if (!options.sign) {
			return { signed: false, urls: null }
		}
		const token = `tok-${asset.assetId}-${options.expiresIn}`
		return {
			expiresAt: new Date(Date.now() + options.expiresIn * 1000).toISOString(),
			signed: true,
			token,
			urls: urls(token),
		}
	}
}
