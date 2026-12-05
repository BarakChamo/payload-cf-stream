'use client'

/**
 * @description The upload form of the member-upload example: the plugin's `VideoUploader`, which
 * refreshes the page once a video is uploaded and again when it's ready.
 */
import { useRouter } from 'next/navigation.js'
import { VideoUploader } from 'payload-video-streaming/react'

export function MemberUploadForm() {
	const router = useRouter()
	return (
		<VideoUploader
			// Mirrors `upload.maxFileSize`, so oversized files are refused before uploading.
			maxFileSize={2 * 1024 ** 3}
			// Refresh the list as soon as the upload is in, and again when it's ready.
			onReady={() => {
				router.refresh()
			}}
			onUploaded={() => {
				router.refresh()
			}}
			// This app has no webhooks in development, so ask the provider while waiting. With webhooks
			// (or `syncPendingTask`) configured, leave it off.
			sync
		/>
	)
}
