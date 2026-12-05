import type { MuxDataQuery } from './clientBase.js'
import { MuxUploadClient } from './clientUploads.js'
import { MuxError } from './errors.js'
import type {
	MuxAsset,
	MuxCreateAssetRequest,
	MuxCreateTrackRequest,
	MuxEngagementHeatmap,
	MuxListAssetsQuery,
	MuxListAssetsResponse,
	MuxMetricBreakdown,
	MuxMetricOverall,
	MuxMetricTimeseries,
	MuxPlaybackId,
	MuxPlaybackPolicy,
	MuxSigningKey,
	MuxStaticRendition,
	MuxStaticRenditionResolution,
	MuxTrack,
	MuxUpdateAssetRequest,
	MuxUpdateTrackRequest,
} from './types.js'

export { DEFAULT_MUX_API_BASE_URL, MUX_CHUNK_MULTIPLE } from './clientBase.js'
export type { MuxClientOptions, MuxDataQuery } from './clientBase.js'
export { MuxError } from './errors.js'

const enc = encodeURIComponent

/**
 * @description Minimal, dependency-free client for the Mux Video REST API (HTTP Basic auth, `{ data
 * }` envelopes). Retries 429 and 5xx responses with exponential backoff, honouring `Retry-After`.
 * The transport and direct uploads live in the classes it extends (`clientBase.ts`,
 * `clientUploads.ts`).
 *
 * @see https://www.mux.com/docs/api-reference
 */
export class MuxClient extends MuxUploadClient {
	// ---------------------------------------------------------------------------
	// Assets
	// ---------------------------------------------------------------------------

	public async createAsset(body: MuxCreateAssetRequest): Promise<MuxAsset> {
		return this.request<MuxAsset>('/video/v1/assets', { json: body, method: 'POST' })
	}

	public async getAsset(assetId: string): Promise<MuxAsset> {
		return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`)
	}

	public async listAssets(query: MuxListAssetsQuery = {}): Promise<MuxListAssetsResponse> {
		return this.requestRaw<MuxListAssetsResponse>('/video/v1/assets', { query })
	}

	public async updateAsset(assetId: string, body: MuxUpdateAssetRequest): Promise<MuxAsset> {
		return this.request<MuxAsset>(`/video/v1/assets/${enc(assetId)}`, {
			json: body,
			method: 'PATCH',
		})
	}

	/**
	 * @description Clears the asset's `thumbnail_time`, returning it to Mux's default frame (the
	 * middle of the video).
	 */
	public async deleteThumbnailTime(assetId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/thumbnail-time`, { method: 'DELETE' })
	}

	/** @description Deletes an asset. Resolves `false` if it did not exist. */
	public async deleteAsset(assetId: string): Promise<boolean> {
		try {
			await this.request(`/video/v1/assets/${enc(assetId)}`, { method: 'DELETE' })
			return true
		} catch (error) {
			if (error instanceof MuxError && error.isNotFound) {
				return false
			}
			throw error
		}
	}

	// ---------------------------------------------------------------------------
	// Playback ids
	// ---------------------------------------------------------------------------

	public async createPlaybackId(
		assetId: string,
		policy: MuxPlaybackPolicy,
	): Promise<MuxPlaybackId> {
		return this.request<MuxPlaybackId>(`/video/v1/assets/${enc(assetId)}/playback-ids`, {
			json: { policy },
			method: 'POST',
		})
	}

	public async deletePlaybackId(assetId: string, playbackId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/playback-ids/${enc(playbackId)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Tracks (captions and alternate audio)
	// ---------------------------------------------------------------------------

	public async createTrack(assetId: string, body: MuxCreateTrackRequest): Promise<MuxTrack> {
		return this.request<MuxTrack>(`/video/v1/assets/${enc(assetId)}/tracks`, {
			json: body,
			method: 'POST',
		})
	}

	/** @description Renames a track (`name` must stay unique among the asset's tracks of its type). */
	public async updateTrack(
		assetId: string,
		trackId: string,
		body: MuxUpdateTrackRequest,
	): Promise<MuxTrack> {
		return this.request<MuxTrack>(`/video/v1/assets/${enc(assetId)}/tracks/${enc(trackId)}`, {
			json: body,
			method: 'PATCH',
		})
	}

	public async deleteTrack(assetId: string, trackId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/tracks/${enc(trackId)}`, {
			method: 'DELETE',
		})
	}

	/** @description Starts automatic captions from an audio track. Resolves the new text tracks. */
	public async generateSubtitles(
		assetId: string,
		audioTrackId: string,
		subtitles: { language_code: string; name?: string }[],
	): Promise<MuxTrack[]> {
		return this.request<MuxTrack[]>(
			`/video/v1/assets/${enc(assetId)}/tracks/${enc(audioTrackId)}/generate-subtitles`,
			{
				json: { generated_subtitles: subtitles },
				method: 'POST',
			},
		)
	}

	// ---------------------------------------------------------------------------
	// Static renditions (downloads)
	// ---------------------------------------------------------------------------

	public async createStaticRendition(
		assetId: string,
		resolution: MuxStaticRenditionResolution,
	): Promise<MuxStaticRendition> {
		return this.request<MuxStaticRendition>(`/video/v1/assets/${enc(assetId)}/static-renditions`, {
			json: { resolution },
			method: 'POST',
		})
	}

	public async deleteStaticRendition(assetId: string, renditionId: string): Promise<void> {
		await this.request(`/video/v1/assets/${enc(assetId)}/static-renditions/${enc(renditionId)}`, {
			method: 'DELETE',
		})
	}

	// ---------------------------------------------------------------------------
	// Signing keys (need an access token with System write permission)
	// ---------------------------------------------------------------------------

	public async createSigningKey(): Promise<MuxSigningKey> {
		return this.request<MuxSigningKey>('/system/v1/signing-keys', { method: 'POST' })
	}

	public async listSigningKeys(): Promise<MuxSigningKey[]> {
		return this.request<MuxSigningKey[]>('/system/v1/signing-keys')
	}

	public async deleteSigningKey(id: string): Promise<void> {
		await this.request(`/system/v1/signing-keys/${enc(id)}`, { method: 'DELETE' })
	}

	// ---------------------------------------------------------------------------
	// Mux Data (needs an access token with Mux Data read permission)
	// ---------------------------------------------------------------------------

	/**
	 * @description A Data metric (`views`, `playing_time`, `unique_viewers`, …) over a timeframe:
	 * overall, as a timeseries, or broken down.
	 */
	public dataMetric(metric: string, view: 'overall', query: MuxDataQuery): Promise<MuxMetricOverall>
	public dataMetric(
		metric: string,
		view: 'timeseries',
		query: MuxDataQuery,
	): Promise<MuxMetricTimeseries>
	public dataMetric(
		metric: string,
		view: 'breakdown',
		query: MuxDataQuery,
	): Promise<MuxMetricBreakdown>
	public async dataMetric(
		metric: string,
		view: 'breakdown' | 'overall' | 'timeseries',
		{ filters, timeframe, ...query }: MuxDataQuery,
	): Promise<unknown> {
		return this.requestRaw(`/data/v1/metrics/${enc(metric)}/${view}`, {
			query: { ...query, 'filters[]': filters, 'timeframe[]': timeframe },
		})
	}

	/** @description An asset's engagement heatmap (beta). */
	public async engagementHeatmap(
		assetId: string,
		timeframe: [number, number],
	): Promise<MuxEngagementHeatmap> {
		return this.requestRaw(`/data/v1/engagement/assets/${enc(assetId)}/heatmap`, {
			query: { 'timeframe[]': timeframe },
		})
	}
}
