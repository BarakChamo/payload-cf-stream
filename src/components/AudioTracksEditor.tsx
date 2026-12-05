'use client'

import React, { useCallback, useRef, useState } from 'react'

import type { AudioTrack, ProviderCapabilities } from '../core/provider.js'
import type { VideoTranslationKey } from '../translations/index.js'
import type { PluginApi } from './api.js'
import { LANGUAGE_RE, stateText } from './format.js'
import { Notice, PvsButton, StatusPill } from './ui.js'
import { useT } from './useT.js'
import { useTrackList } from './useTrackList.js'

type Caps = Exclude<ProviderCapabilities['audioTracks'], false | undefined>
type Result = Promise<{ audioTracks: AudioTrack[] }>
const EMPTY = { label: '', language: '', url: '' }

/**
 * @description Lists, adds (from a URL or an uploaded file), renames, sets the default of and
 * deletes extra audio tracks.
 */
export function AudioTracksPanel({
	id,
	api,
	caps,
	providerLabel,
	sourceCollection,
}: {
	api: PluginApi
	caps: Caps
	id: number | string
	providerLabel: string
	/**
	 * @description An upload collection editors can upload audio files to
	 * (`audioTracks.sourceCollection`).
	 */
	sourceCollection?: string
}): React.JSX.Element {
	const t = useT()
	const [form, setForm] = useState(EMPTY)
	// Renaming reuses the name field: the add buttons become Save and Cancel.
	const [renaming, setRenaming] = useState<null | string>(null)
	const fileRef = useRef<HTMLInputElement>(null)
	const {
		busy,
		error,
		items: tracks,
		run: runList,
	} = useTrackList<AudioTrack>(
		useCallback(async () => {
			const { audioTracks } = await api.audioTracks(id)
			return audioTracks
		}, [api, id]),
	)
	const run = (fn: () => Result, after?: () => void) => {
		void runList(async () => {
			const { audioTracks } = await fn()
			return audioTracks
		}, after)
	}
	const button = (
		key: VideoTranslationKey,
		onClick: () => void,
		disabled = busy,
		testId?: string,
	) => (
		<PvsButton disabled={disabled} key={key} onClick={onClick} testId={testId}>
			{t(key)}
		</PvsButton>
	)
	const input = (name: keyof typeof EMPTY, placeholder: string, style?: React.CSSProperties) => (
		<input
			aria-label={placeholder}
			className="pvs-input"
			data-testid={`video-audio-${name}`}
			onChange={(e) => {
				setForm({ ...form, [name]: name === 'label' ? e.target.value : e.target.value.trim() })
			}}
			placeholder={placeholder}
			style={style}
			value={form[name]}
		/>
	)

	const label = form.label.trim()
	const languageOk = form.language ? LANGUAGE_RE.test(form.language) : !caps.language
	const canAdd = !busy && Boolean(label) && languageOk
	const sourceUpload =
		sourceCollection !== undefined && sourceCollection !== '' ? sourceCollection : undefined

	const done = () => {
		setForm(EMPTY)
		setRenaming(null)
	}

	const add = (source: () => Promise<{ source?: number | string; url?: string }>) => {
		run(
			async () =>
				api.addAudioTrack(id, { label, language: form.language || undefined, ...(await source()) }),
			done,
		)
	}

	const row = (track: AudioTrack) => (
		<li className="pvs-list__item" data-track={track.label} key={track.id}>
			<span style={{ minWidth: 0 }}>
				{track.label}{' '}
				{typeof track.language === 'string' && track.language !== '' && (
					<code>{track.language}</code>
				)}
			</span>
			<span className="pvs-actions">
				<StatusPill status={track.status === 'processing' ? 'queued' : track.status}>
					{stateText(t, track.status)}
				</StatusPill>
				{track.default === true && (
					<StatusPill tone="success">{t('payload-video-streaming:audioDefault')}</StatusPill>
				)}
			</span>
			<span className="pvs-actions pvs-actions--end">
				{caps.rename &&
					button('payload-video-streaming:audioRename', () => {
						setRenaming(track.id)
						setForm({ ...EMPTY, label: track.label })
					})}
				{caps.setDefault &&
					track.default !== true &&
					track.status === 'ready' &&
					button('payload-video-streaming:audioMakeDefault', () => {
						run(async () => api.updateAudioTrack(id, track.id, { default: true }))
					})}
				{/* A default track can't be deleted until another one becomes the default. */}
				{track.default !== true &&
					button('payload-video-streaming:delete', () => {
						run(async () => api.deleteAudioTrack(id, track.id))
					})}
			</span>
		</li>
	)

	return (
		<section className="pvs-section" data-testid="video-audio-tracks">
			<h4 className="pvs-subtitle">{t('payload-video-streaming:audioTracks')}</h4>
			{tracks === null || tracks.length === 0 ? (
				<span className="pvs-muted">
					{t(tracks ? 'payload-video-streaming:audioEmpty' : 'payload-video-streaming:loading')}
				</span>
			) : (
				<ul className="pvs-list">{tracks.map((track) => row(track))}</ul>
			)}
			{tracks?.some((track) => track.default === true) === true && (
				<span className="pvs-muted">
					{t('payload-video-streaming:audioDefaultNote', { provider: providerLabel })}
				</span>
			)}
			<div className="pvs-actions">
				{input('label', t('payload-video-streaming:audioLabel'))}
				{renaming === null ? (
					<>
						{input('language', t('payload-video-streaming:audioLanguage'), { width: '9rem' })}
						{input('url', t('payload-video-streaming:audioUrl'), { flex: '1 1 16rem' })}
						{button(
							'payload-video-streaming:audioAdd',
							() => {
								add(async () => ({ url: form.url }))
							},
							!canAdd || !/^https?:\/\/\S+$/u.test(form.url),
							'video-audio-add',
						)}
						{sourceUpload !== undefined && (
							<PvsButton
								disabled={!canAdd}
								key="payload-video-streaming:audioUpload"
								onClick={() => {
									fileRef.current?.click()
								}}
								testId="video-audio-upload"
							>
								{t('payload-video-streaming:audioUpload')}
							</PvsButton>
						)}
					</>
				) : (
					<>
						{button(
							'payload-video-streaming:audioSave',
							() => {
								run(async () => api.updateAudioTrack(id, renaming, { label }), done)
							},
							busy || !label,
						)}
						{button('payload-video-streaming:cancel', done, false)}
					</>
				)}
			</div>
			{sourceUpload !== undefined && (
				<input
					accept="audio/*"
					data-testid="video-audio-file"
					hidden
					onChange={(e) => {
						const file = e.target.files?.[0]
						e.target.value = ''
						if (file) {
							add(async () => ({ source: await api.uploadToCollection(sourceUpload, file) }))
						}
					}}
					ref={fileRef}
					type="file"
				/>
			)}
			<span className="pvs-muted">
				{t('payload-video-streaming:audioHint', { provider: providerLabel })}
			</span>
			{form.language && !languageOk && (
				<Notice tone="warning">{t('payload-video-streaming:captionLanguageInvalid')}</Notice>
			)}
			{error !== null && error !== '' && <Notice tone="danger">{error}</Notice>}
		</section>
	)
}
