/** @description The asset helpers of a fake whose videos live in a state object with a `videos` map. */

/** @description What a fake's state offers for those helpers. */
interface VideoStoreState {
	/** @description Finishes the upload of an asset still waiting for its bytes; returns its id. */
	simulateUpload: (assetId: string) => string
	videos: Map<string, unknown>
}

/**
 * @description Base of the fakes that keep their videos in a state object: the asset helpers of
 * `FakeProviderServer` that only read or change that map.
 */
export abstract class FakeVideoStore {
	protected abstract readonly state: VideoStoreState

	public assetIds(): string[] {
		return [...this.state.videos.keys()]
	}

	public hasAsset(assetId: string): boolean {
		return this.state.videos.has(assetId)
	}

	public removeAsset(assetId: string): void {
		this.state.videos.delete(assetId)
	}

	public simulateUpload(ref: { assetId?: null | string }): { assetId: string } {
		return { assetId: this.state.simulateUpload(ref.assetId ?? '') }
	}
}
