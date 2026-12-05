import type { PayloadRequest } from 'payload'

import type { VideoProvider } from '../core/provider.js'
import type { CreateUploadResult, VideoDoc } from '../types.js'
import { importFromUrl, listWatermarks, uploadFile } from './imports.js'
import { ServiceBase } from './serviceBase.js'
import { applySigning, signedFor } from './signing.js'
import type {
	CreateUploadArgs,
	ImportFromUrlArgs,
	UploadFileArgs,
	UploadRulesInput,
	WatermarkChoices,
} from './types.js'
import { checkUploadRules, createUpload } from './uploads.js'

export abstract class ServiceUploads extends ServiceBase {
	// Uploads

	/**
	 * @description Whether a provider's videos are signed: its own setting (`signedPlayback`, the
	 * same for all of its videos), else the plugin's `upload.signedPlayback`. Providers with
	 * per-video signing (custom providers declaring `signedPlayback: 'video'`) take `requested`
	 * first.
	 */
	public signedFor(provider: VideoProvider, requested?: boolean): boolean {
		return signedFor(this.self, provider, requested)
	}

	/**
	 * @description Updates every video whose signing differs from its provider's setting (after you change
	 * `signedPlayback`), `limit` at a time. Videos also update on their own when they next sync.
	 */
	public async applySigning({
		limit = 100,
		req,
	}: { limit?: number; req?: PayloadRequest } = {}): Promise<{
		failed: number
		updated: number
	}> {
		return applySigning(this.self, limit, await this.resolveReq(req))
	}

	/**
	 * @description Applies `upload.maxFileSize`, `upload.allowedTypes` and `upload.validate` to a
	 * browser upload (`size`) or an import (`url`). Throws an HTTP error (413, 415 or 400) when one
	 * refuses it. The endpoints call it; server code calling `createUpload()` or `importFromUrl()`
	 * directly is trusted.
	 */
	public async checkUploadRules(input: UploadRulesInput): Promise<void> {
		return checkUploadRules(this.self, input)
	}

	/**
	 * @description Creates an upload for a browser (or any client) and a document to track it. Pass
	 * `id` to replace the video of an existing document (it keeps its provider). The result says how
	 * to send the file.
	 */
	public async createUpload(args: CreateUploadArgs): Promise<CreateUploadResult> {
		return createUpload(this.self, args, await this.resolveReq(args.req))
	}

	/**
	 * @description Imports a video from a public URL (the provider fetches it) and creates a document
	 * for it.
	 */
	public async importFromUrl(args: ImportFromUrlArgs): Promise<VideoDoc> {
		return importFromUrl(this.self, args, await this.resolveReq(args.req))
	}

	/**
	 * @description Uploads a file from the server (Buffer/Uint8Array/Blob) and creates a document for
	 * it.
	 */
	public async uploadFile(args: UploadFileArgs): Promise<VideoDoc> {
		return uploadFile(this.self, args, await this.resolveReq(args.req))
	}

	/**
	 * @description The watermarks an uploader may choose (those `req` may read), and the default's
	 * id, for providers with `capabilities.watermarks`. Empty when `watermarks` is off.
	 */
	public async listWatermarks(req?: PayloadRequest): Promise<WatermarkChoices> {
		return listWatermarks(this.self, await this.resolveReq(req))
	}
}
