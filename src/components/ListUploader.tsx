'use client'

import React, { useState } from 'react'

import type { ClientProviderInfo } from '../core/provider.js'
import { BulkUploader } from './BulkUploader.js'
import { errorMessage } from './errorMessage.js'
import { Notice, PvsButton } from './ui.js'
import { Uploader } from './Uploader.js'
import { usePluginApi } from './usePluginApi.js'
import { useT } from './useT.js'
import { WebhookStatusPanel } from './WebhookStatusPanel.js'

interface ListUploaderProps {
	collectionSlug: string
	defaultProvider?: string
	providers?: ClientProviderInfo[]
	watermarks?: boolean
}

/** @description Shown above the videos list: quick upload and import-from-URL. */
export function ListUploader(
	props: { clientProps?: ListUploaderProps } & Partial<ListUploaderProps>,
): React.JSX.Element {
	const merged = { ...props.clientProps, ...props }
	const { defaultProvider, providers = [], watermarks } = merged
	const collectionSlug = merged.collectionSlug ?? ''
	const provider = providers.find((p) => p.id === defaultProvider) ?? providers[0]
	const canImport = providers.some((p) => p.capabilities.importFromUrl)
	const { adminRoute, api } = usePluginApi(collectionSlug)
	const t = useT()
	const [mode, setMode] = useState<'bulk' | 'closed' | 'import' | 'upload'>('closed')
	const [bulk, setBulk] = useState<{
		files: File[]
		provider?: string
		watermark?: null | number | string
	}>({ files: [] })
	const [url, setUrl] = useState('')
	const [title, setTitle] = useState('')
	const [busy, setBusy] = useState(false)
	const [error, setError] = useState<null | string>(null)

	const open = (id: number | string) => {
		globalThis.location.assign(`${adminRoute}/collections/${collectionSlug}/${id}`)
	}

	const providerName =
		(providers.length > 1 ? undefined : provider?.label) ??
		t('payload-video-streaming:yourVideoProvider')

	return (
		<div
			className="pvs pvs-container pvs-card"
			data-testid="video-list-uploader"
			style={{ marginBottom: 'var(--pvs-space)' }}
		>
			<div className="pvs-row">
				<span className="pvs-muted" data-testid="video-list-intro">
					{t('payload-video-streaming:listIntro', { provider: providerName })}
				</span>
				<div className="pvs-actions">
					<PvsButton
						kind={mode === 'upload' || mode === 'bulk' ? 'secondary' : 'primary'}
						onClick={() => {
							setMode(mode === 'upload' ? 'closed' : 'upload')
						}}
						testId="video-open-upload"
					>
						{t('payload-video-streaming:uploadVideo')}
					</PvsButton>
					{canImport && (
						<PvsButton
							onClick={() => {
								setMode(mode === 'import' ? 'closed' : 'import')
							}}
							testId="video-open-import"
						>
							{t('payload-video-streaming:importFromUrl')}
						</PvsButton>
					)}
				</div>
			</div>
			<WebhookStatusPanel api={api} />
			{mode === 'upload' && (
				<Uploader
					api={api}
					onComplete={(result) => {
						open(result.id)
					}}
					onFiles={(files, chosen, watermark) => {
						setBulk({ files, provider: chosen, watermark })
						setMode('bulk')
					}}
					provider={provider?.id}
					providers={providers}
					watermarks={watermarks}
				/>
			)}
			{mode === 'bulk' && (
				<BulkUploader
					api={api}
					docHref={(id) => `${adminRoute}/collections/${collectionSlug}/${id}`}
					initialFiles={bulk.files}
					onClose={() => {
						globalThis.location.reload()
					}}
					provider={bulk.provider}
					watermark={bulk.watermark}
				/>
			)}
			{mode === 'import' && (
				<form
					className="pvs-actions"
					onSubmit={(e) => {
						e.preventDefault()
						setBusy(true)
						setError(null)
						api
							.importFromUrl(
								url,
								title || undefined,
								provider?.capabilities.importFromUrl === true
									? provider.id
									: providers.find((p) => p.capabilities.importFromUrl)?.id,
							)
							.then(({ doc }) => {
								open(doc.id)
							})
							.catch((error_: unknown) => {
								setError(errorMessage(error_))
							})
							.finally(() => {
								setBusy(false)
							})
					}}
				>
					<input
						aria-label={t('payload-video-streaming:importUrl')}
						className="pvs-input"
						data-testid="video-import-url"
						onChange={(e) => {
							setUrl(e.target.value)
						}}
						placeholder="https://example.com/video.mp4"
						required
						style={{ flex: '3 1 18rem' }}
						type="url"
						value={url}
					/>
					<input
						aria-label={t('payload-video-streaming:importTitle')}
						className="pvs-input"
						onChange={(e) => {
							setTitle(e.target.value)
						}}
						placeholder={t('payload-video-streaming:importTitlePlaceholder')}
						style={{ flex: '1 1 10rem' }}
						value={title}
					/>
					<PvsButton disabled={busy} kind="primary" testId="video-import-submit" type="submit">
						{busy
							? t('payload-video-streaming:importing')
							: t('payload-video-streaming:importButton')}
					</PvsButton>
				</form>
			)}
			{error !== null && error !== '' && <Notice tone="danger">{error}</Notice>}
		</div>
	)
}
