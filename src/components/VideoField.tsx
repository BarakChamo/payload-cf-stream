'use client'

import { useDocumentInfo } from '@payloadcms/ui'
import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import type { VideoDoc } from '../types.js'
import { CreateVideoCard } from './CreateVideoCard.js'
import { UploadVideoCard } from './UploadVideoCard.js'
import { usePluginApi } from './usePluginApi.js'
import { usePollWhilePending, useSyncedVideo } from './useSyncedVideo.js'
import { useT } from './useT.js'
import { useVideoFormFields } from './useVideoFormFields.js'
import { VideoReadyPanels } from './VideoReadyPanels.js'
import { VideoStatusHeader } from './VideoStatusHeader.js'

interface VideoFieldClientProps {
	collectionSlug: string
	defaultProvider?: string
	/** @description How often to poll while the provider is processing, in ms. */
	pollIntervalMs?: number
	/** @description The configured providers and what they support. */
	providers?: ClientProviderInfo[]
	/** @description Offer a watermark choice when uploading (`watermarks` option). */
	watermarks?: boolean
}

/** @description A non-empty string, else `undefined`. */
const nonEmpty = (value: string | undefined): string | undefined =>
	value === '' ? undefined : value

/**
 * @description The video's state: the last sync's document when there is one, else the form's
 * fields.
 */
const useVideoState = (synced: null | Partial<VideoDoc>, defaultProvider: string | undefined) => {
	const form = useVideoFormFields()
	const status = synced?.status ?? form.status ?? null
	const info: Partial<VideoDoc> = synced ?? {
		duration: form.duration,
		error: { code: form.errorCode, message: form.errorMessage },
		height: form.height,
		signedPlayback: form.signed,
		size: form.size,
		width: form.width,
	}
	return {
		formWatermark: form.watermark,
		info,
		pendingUpload: synced?.uploadId ?? form.uploadId,
		providerId: synced?.provider ?? form.provider ?? defaultProvider,
		ready: synced?.readyToStream ?? form.ready ?? status === 'ready',
		status,
		uid: synced?.assetId ?? form.assetId,
	}
}

/** @description The client props, passed nested (`clientProps`) or flat, with their defaults. */
const resolveProps = (
	props: { clientProps?: VideoFieldClientProps } & Partial<VideoFieldClientProps>,
) => {
	const merged = { ...props.clientProps, ...props }
	return {
		collectionSlug: merged.collectionSlug ?? '',
		defaultProvider: merged.defaultProvider,
		pollIntervalMs: merged.pollIntervalMs ?? 3000,
		providers: merged.providers ?? [],
		watermarks: merged.watermarks,
	}
}

/**
 * @description The main admin UI for a video document: upload / replace, processing status, player preview,
 * captions and downloads. Panels appear only when the document's provider supports them.
 */
export function VideoField(
	props: { clientProps?: VideoFieldClientProps } & Partial<VideoFieldClientProps>,
): React.JSX.Element {
	const { collectionSlug, defaultProvider, pollIntervalMs, providers, watermarks } =
		resolveProps(props)
	const { id } = useDocumentInfo()
	const { adminRoute, api } = usePluginApi(collectionSlug)
	const t = useT()
	const [replacing, setReplacing] = useState(false)
	const { sync, syncError, synced } = useSyncedVideo({ api, id, watermarks })
	const state = useVideoState(synced, defaultProvider)
	const { info, ready, status, uid } = state
	const pendingUpload = state.pendingUpload ?? undefined
	usePollWhilePending(sync, { id, pendingUpload, pollIntervalMs, ready, status, uid })
	const provider = providers.find((p) => p.id === state.providerId) ?? providers[0]
	const caps = provider?.capabilities
	const providerLabel = provider?.label ?? t('payload-video-streaming:theVideoProvider')
	const hasVideo = nonEmpty(uid) !== undefined || nonEmpty(pendingUpload) !== undefined

	if (id === undefined || id === '' || id === 0) {
		return (
			<CreateVideoCard
				adminRoute={adminRoute}
				api={api}
				collectionSlug={collectionSlug}
				defaultProvider={defaultProvider}
				providers={providers}
				watermarks={watermarks}
			/>
		)
	}

	if (!hasVideo || replacing) {
		return (
			<UploadVideoCard
				api={api}
				id={id}
				onCancel={() => {
					setReplacing(false)
				}}
				onComplete={() => {
					// Leave replace mode only once the document is re-read: the form still holds the
					// original video's fields, which would briefly show the panels for a video that's gone.
					void sync().then(() => {
						setReplacing(false)
					})
				}}
				providerId={state.providerId}
				providers={providers}
				replacing={replacing}
				// A replacement keeps the video's watermark unless the editor picks another.
				watermark={hasVideo ? state.formWatermark : undefined}
				watermarks={watermarks}
			/>
		)
	}

	return (
		<div className="pvs pvs-container pvs-card" data-testid="video-video-field">
			<VideoStatusHeader
				error={info.error}
				onReplace={() => {
					setReplacing(true)
				}}
				onSync={() => {
					void sync()
				}}
				pct={caps?.progress === true ? (synced?.progress ?? null) : null}
				providerLabel={providerLabel}
				status={status}
				syncError={syncError}
			/>

			<VideoReadyPanels
				api={api}
				caps={caps}
				id={id}
				info={info}
				providerLabel={providerLabel}
				providerName={provider?.label}
				ready={ready}
				uid={uid}
			/>
		</div>
	)
}
