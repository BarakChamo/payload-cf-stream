/** @description The state of a fake Mux server and the logic its routes share. */
import type { KeyObject } from 'node:crypto'

import type { VideoStatus } from '../../core/status.js'
import type {
	MuxAsset,
	MuxInput,
	MuxMp4Support,
	MuxNewAssetSettings,
	MuxStaticRendition,
	MuxUpload,
	MuxWebhookEvent,
} from '../../providers/mux/types.js'
import { FakeServerHost, generateRsaKeyPair, ignoreDeliveryFailure } from '../shared/http.js'
import type { FakeRequestLog } from '../types.js'
import { event, signedEvent } from './events.js'
import { newId } from './http.js'
import { NEUTRAL_TO_MUX } from './types.js'
import type {
	FakeMuxTrackSource,
	FakeUpload,
	MuxFakeSettings,
	RenditionName,
	UploadFailure,
} from './types.js'

export const publicUpload = (upload: FakeUpload): MuxUpload => {
	const { received: _r, ...rest } = upload
	return rest
}

const markReady = (asset: MuxAsset): void => {
	asset.status = 'ready'
	delete asset.errors
	asset.progress = { progress: 100, state: 'completed' }
	asset.duration = asset.duration !== undefined && asset.duration > 0 ? asset.duration : 5
	asset.aspect_ratio = '16:9'
	asset.resolution_tier = '720p'
	asset.max_stored_resolution = 'HD'
	const others = (asset.tracks ?? []).filter(
		(t) => t.type === 'text' || (t.type === 'audio' && t.primary !== true),
	)
	asset.tracks = [
		{
			duration: asset.duration,
			id: `${asset.id}-video`,
			max_frame_rate: 30,
			max_height: 720,
			max_width: 1280,
			type: 'video',
		},
		{
			duration: asset.duration,
			id: `${asset.id}-audio`,
			language_code: 'en',
			primary: true,
			status: 'ready',
			type: 'audio',
		},
		...others,
	]
}

const MP4_SUPPORT_FILES: Record<Exclude<MuxMp4Support, 'none'>, RenditionName[]> = {
	'audio-only': ['audio.m4a'],
	'audio-only,capped-1080p': ['audio.m4a', 'capped-1080p.mp4'],
	'capped-1080p': ['capped-1080p.mp4'],
	standard: ['low.mp4', 'medium.mp4', 'high.mp4'],
}

/**
 * @description Gives an asset MP4s through the deprecated `mp4_support`: one aggregate
 * `static_renditions.status` and, once ready, files without `id` or `status`. `none` removes them.
 */
export const applyMp4Support = (
	asset: MuxAsset,
	mp4Support: MuxMp4Support,
	status: 'errored' | 'preparing' | 'ready',
): void => {
	if (mp4Support === 'none') {
		asset.mp4_support = 'none'
		delete asset.static_renditions
		return
	}
	const names = MP4_SUPPORT_FILES[mp4Support]
	asset.mp4_support = mp4Support
	const files = names.map((name): MuxStaticRendition => ({
		ext: name.endsWith('.m4a') ? 'm4a' : 'mp4',
		filesize: '1024',
		name,
	}))
	asset.static_renditions = { status, ...(status === 'ready' ? { files } : {}) }
}

const optionalFields = (settings: MuxNewAssetSettings): Partial<MuxAsset> => ({
	...(settings.max_resolution_tier === undefined
		? {}
		: { max_resolution_tier: settings.max_resolution_tier }),
	...(settings.meta && Object.keys(settings.meta).length > 0 ? { meta: { ...settings.meta } } : {}),
	...(settings.passthrough !== undefined && settings.passthrough !== ''
		? { passthrough: settings.passthrough }
		: {}),
})

export class MuxState {
	public readonly assets = new Map<string, MuxAsset>()
	public dataAccess = true
	public readonly host: FakeServerHost
	public readonly keys = new Map<string, KeyObject>()
	public readonly overlays = new Map<string, MuxInput[]>()
	public readonly requests: FakeRequestLog[] = []
	public readonly settings: MuxFakeSettings
	public tokenId: string
	public tokenSecret: string
	public readonly trackSources: FakeMuxTrackSource[] = []
	public uploadFailures: UploadFailure[] = []
	public readonly uploads = new Map<string, FakeUpload>()
	public webhook: { secret: string; url: string } | null = null

	public constructor(tokenId: string, tokenSecret: string, settings: MuxFakeSettings) {
		this.tokenId = tokenId
		this.tokenSecret = tokenSecret
		this.settings = settings
		this.host = new FakeServerHost(settings.port, settings.publicUrl)
	}

	public get baseUrl(): string {
		return this.host.baseUrl
	}

	/** @description The `Authorization` header of the fake's access token. */
	public get basicAuth(): string {
		return `Basic ${Buffer.from(`${this.tokenId}:${this.tokenSecret}`).toString('base64')}`
	}

	public reset(): void {
		this.assets.clear()
		this.overlays.clear()
		this.uploads.clear()
		this.requests.length = 0
		this.trackSources.length = 0
		this.webhook = null
		this.keys.clear()
		this.uploadFailures = []
		this.dataAccess = true
	}

	public schedule(fn: () => void, delay: number): void {
		this.host.schedule(fn, delay)
	}

	/** @description Registers a new signing key and returns it as Mux does (base64 PEM). */
	public createSigningKey(): { keyId: string; privateKey: string } {
		const { privateKey, publicKey } = generateRsaKeyPair()
		const keyId = newId()
		this.keys.set(keyId, publicKey)
		const pem = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
		return { keyId, privateKey: Buffer.from(pem).toString('base64') }
	}

	public mustGet(assetId: string): MuxAsset {
		const asset = this.assets.get(assetId)
		if (!asset) {
			throw new Error(`FakeMux: unknown asset ${assetId}`)
		}
		return asset
	}

	public newAsset(settings: MuxNewAssetSettings, uploadId?: string): MuxAsset {
		const id = newId()
		const asset: MuxAsset = {
			created_at: String(Math.floor(Date.now() / 1000)),
			id,
			...optionalFields(settings),
			playback_ids: (settings.playback_policies ?? []).map((policy) => ({ id: newId(), policy })),
			progress: { progress: 0, state: 'ingesting' },
			status: 'preparing',
			...(settings.test === true ? { test: true } : {}),
			tracks: [],
			...(uploadId !== undefined && uploadId !== '' ? { upload_id: uploadId } : {}),
			video_quality: settings.video_quality ?? 'basic',
		}
		this.assets.set(id, asset)
		const overlays = (settings.inputs ?? []).filter((input) => input.overlay_settings !== undefined)
		if (overlays.length > 0) {
			this.overlays.set(id, overlays)
		}
		return asset
	}

	public setStatus(
		assetId: string,
		status: VideoStatus,
		error?: { code?: string; message?: string },
	): void {
		const asset = this.mustGet(assetId)
		const state = NEUTRAL_TO_MUX[status]
		if (state === 'ready') {
			markReady(asset)
			return
		}
		asset.status = state
		delete asset.errors
		if (state === 'errored') {
			asset.errors = {
				messages: [error?.message ?? 'The video could not be processed'],
				type: error?.code ?? 'invalid_input',
			}
			asset.progress = { progress: -1, state: 'errored' }
		} else {
			asset.progress =
				status === 'processing'
					? { progress: 50, state: 'transcoding' }
					: { progress: 0, state: 'ingesting' }
		}
	}

	/**
	 * @description Moves a new asset through processing to ready (when `autoProcess`), sending
	 * webhooks.
	 */
	public ingest(asset: MuxAsset): void {
		void this.sendWebhook(event('video.asset.created', 'asset', asset.id, asset))
		if (!this.settings.autoProcess) {
			return
		}
		const delay = this.settings.processingDelayMs
		const unchanged = () => this.assets.get(asset.id) === asset && asset.status === 'preparing'
		this.schedule(() => {
			if (!unchanged()) {
				return
			}
			asset.progress = { progress: 50, state: 'transcoding' }
			this.schedule(() => {
				if (!unchanged()) {
					return
				}
				markReady(asset)
				void this.sendWebhook(event('video.asset.ready', 'asset', asset.id, asset))
			}, delay / 2)
		}, delay / 2)
	}

	public completeUpload(upload: FakeUpload): void {
		const asset = this.newAsset(upload.new_asset_settings ?? {}, upload.id)
		upload.status = 'asset_created'
		upload.asset_id = asset.id
		void this.sendWebhook(
			event('video.upload.asset_created', 'upload', upload.id, publicUpload(upload)),
		)
		this.ingest(asset)
	}

	public async sendWebhook(webhookEvent: MuxWebhookEvent): Promise<void> {
		if (!this.webhook) {
			return
		}
		const { body, headers } = signedEvent(webhookEvent, this.webhook.secret)
		await fetch(this.webhook.url, { body, headers, method: 'POST' }).catch(ignoreDeliveryFailure)
	}

	/**
	 * @description Marks an upload as cancelled, timed out or errored (it then never becomes an
	 * asset).
	 */
	public failUpload(uploadId: string, status: 'cancelled' | 'errored' | 'timed_out'): void {
		const upload = this.uploads.get(uploadId)
		if (!upload) {
			throw new Error(`FakeMux: unknown upload ${uploadId}`)
		}
		upload.status = status
		if (status === 'errored') {
			upload.error = { message: 'The file could not be read', type: 'invalid_input' }
		}
	}
}
