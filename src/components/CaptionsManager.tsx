'use client'

import React, { useCallback, useRef, useState } from 'react'

import type { PluginApi } from './api.js'
import { LANGUAGE_RE, stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'
import { useTrackList } from './useTrackList.js'

interface Caption {
	generated?: boolean | null
	label?: null | string
	language: string
	status?: null | string
}

/**
 * @description Lists, uploads (.vtt), AI-generates and deletes caption tracks (as far as the
 * provider supports).
 */
export function CaptionsManager({
	id,
	api,
	canGenerate = true,
	canUpload = true,
}: {
	api: PluginApi
	canGenerate?: boolean
	canUpload?: boolean
	id: number | string
}): React.JSX.Element {
	const t = useT()
	const [language, setLanguage] = useState('en')
	const fileRef = useRef<HTMLInputElement>(null)
	const {
		busy,
		error,
		items: captions,
		run: runList,
	} = useTrackList<Caption>(
		useCallback(async () => {
			const { captions: list } = await api.captions(id)
			return list
		}, [api, id]),
	)
	const run = async (fn: () => Promise<{ captions: Caption[] }>) =>
		runList(async () => {
			const { captions: list } = await fn()
			return list
		})

	const validLanguage = LANGUAGE_RE.test(language)

	let list: React.ReactNode
	if (captions === null) {
		list = <span className="pvs-muted">{t('payload-video-streaming:loading')}</span>
	} else if (captions.length === 0) {
		list = <span className="pvs-muted">{t('payload-video-streaming:captionsEmpty')}</span>
	} else {
		list = (
			<ul className="pvs-list">
				{captions.map((c) => (
					<li className="pvs-list__item" key={c.language}>
						<span style={{ minWidth: 0 }}>
							<code>{c.language}</code>{' '}
							{typeof c.label === 'string' && c.label !== '' && c.label !== c.language
								? c.label
								: ''}
							{c.generated === true ? ` ${t('payload-video-streaming:captionGenerated')}` : ''}
						</span>
						<span>
							<StatusPill status={c.status === 'processing' ? 'queued' : (c.status ?? 'ready')}>
								{stateText(t, c.status ?? 'ready')}
							</StatusPill>
						</span>
						<span className="pvs-actions pvs-actions--end">
							<PvsButton
								disabled={busy}
								onClick={() => {
									void run(async () => api.deleteCaption(id, c.language))
								}}
							>
								{t('payload-video-streaming:delete')}
							</PvsButton>
						</span>
					</li>
				))}
			</ul>
		)
	}

	return (
		<section className="pvs-section" data-testid="video-captions">
			<h4 className="pvs-subtitle">{t('payload-video-streaming:captions')}</h4>
			{list}
			<div className="pvs-actions">
				<input
					aria-label={t('payload-video-streaming:captionLanguage')}
					className="pvs-input"
					data-testid="video-caption-language"
					onChange={(e) => {
						setLanguage(e.target.value.trim())
					}}
					placeholder="en"
					style={{ width: '6rem' }}
					value={language}
				/>
				{canUpload && (
					<PvsButton
						disabled={busy || !validLanguage}
						onClick={() => fileRef.current?.click()}
						testId="video-caption-upload"
					>
						{t('payload-video-streaming:captionsUpload')}
					</PvsButton>
				)}
				{canGenerate && (
					<PvsButton
						disabled={busy || !validLanguage}
						onClick={() => {
							void run(async () => api.generateCaption(id, language))
						}}
					>
						{t('payload-video-streaming:captionsGenerate')}
					</PvsButton>
				)}
				<input
					accept=".vtt,text/vtt"
					data-testid="video-caption-file"
					hidden
					onChange={(e) => {
						const file = e.target.files?.[0]
						e.target.value = ''
						if (file) {
							void run(async () => api.uploadCaption(id, language, file))
						}
					}}
					ref={fileRef}
					type="file"
				/>
			</div>
			{!validLanguage && (
				<Notice tone="warning">{t('payload-video-streaming:captionLanguageInvalid')}</Notice>
			)}
			{error !== null && error !== '' && <Notice tone="danger">{error}</Notice>}
		</section>
	)
}
