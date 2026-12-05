'use client'

/**
 * @description Building blocks for the admin components: Payload's own Button and Pill (so actions
 * and statuses look like the rest of the admin on Payload 3 and 4), plus notices and progress bars
 * styled with the admin's design tokens (styles.css).
 */
import { Button, Pill } from '@payloadcms/ui'
import React from 'react'

import './styles.css'
import { statusText, statusTone } from './format.js'
import { useT } from './useT.js'

interface ButtonProps {
	'aria-label'?: string
	children: React.ReactNode
	disabled?: boolean
	/** @description `primary` for the main action of a panel, `secondary` otherwise. */
	kind?: 'primary' | 'secondary'
	onClick?: () => void
	testId?: string
	type?: 'button' | 'submit'
}

/** @description Payload's Button, without its outer margins (panels lay buttons out with gaps). */
export const PvsButton: React.FC<ButtonProps> = ({
	'aria-label': ariaLabel,
	children,
	disabled,
	kind = 'secondary',
	onClick,
	testId,
	type = 'button',
}) => (
	<Button
		buttonStyle={kind}
		disabled={disabled}
		extraButtonProps={{
			...(testId ? { 'data-testid': testId } : {}),
			...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
		}}
		margin={false}
		onClick={onClick}
		size="medium"
		type={type}
	>
		{children}
	</Button>
)

const PILL_STYLE = {
	error: 'error',
	muted: 'light-gray',
	success: 'success',
	warning: 'warning',
} as const

/**
 * @description A status as Payload's Pill: ready (success), in progress (warning), failed (error)
 * or unknown.
 */
export const StatusPill: React.FC<{
	children?: React.ReactNode
	status?: null | string
	testId?: string
	tone?: keyof typeof PILL_STYLE
}> = ({ children, status, testId, tone }) => {
	const t = useT()
	return (
		<span data-testid={testId} style={{ display: 'inline-flex' }}>
			<Pill pillStyle={PILL_STYLE[tone ?? statusTone(status)]} size="small">
				{children ?? statusText(t, status)}
			</Pill>
		</span>
	)
}

/** @description Renders `code` spans in text (setup text is written for the CLI and docs too). */
export const withCode = (text: string): React.ReactNode =>
	text.split(/(`[^`]+`)/).map((part, i) =>
		part.startsWith('`') && part.endsWith('`') ? (
			<code className="pvs-mono" key={i}>
				{part.slice(1, -1)}
			</code>
		) : (
			part
		),
	)

/** @description An inline message: errors (announced to screen readers), warnings and information. */
export const Notice: React.FC<{
	children: React.ReactNode
	testId?: string
	tone?: 'danger' | 'info' | 'warning'
}> = ({ children, testId, tone = 'info' }) => (
	<p
		className={`pvs-notice pvs-notice--${tone}`}
		data-testid={testId}
		role={tone === 'danger' ? 'alert' : undefined}
	>
		{children}
	</p>
)

/** @description A thin progress bar; `value` in percent. */
export const Progress: React.FC<{ label: string; value: number }> = ({ label, value }) => {
	const pct = Math.max(0, Math.min(100, value))
	return (
		<div
			aria-label={label}
			aria-valuemax={100}
			aria-valuemin={0}
			aria-valuenow={Math.round(pct)}
			className="pvs-progress"
			role="progressbar"
		>
			<div className="pvs-progress__bar" style={{ width: `${pct}%` }} />
		</div>
	)
}

/**
 * @description A thumbnail URL sized for small previews where the provider resizes on request (Cloudflare and
 * Mux public images take `height`). Signed URLs carry their image options in the token, and Bunny
 * serves fixed files, so those are returned unchanged.
 */
export const sizedThumbnail = (
	url: string,
	provider: null | string | undefined,
	height: number,
): string => {
	if (provider !== 'cloudflare' && provider !== 'mux') {
		return url
	}
	try {
		const parsed = new URL(url)
		if (parsed.searchParams.has('token')) {
			return url
		}
		parsed.searchParams.set('height', String(height))
		return parsed.toString()
	} catch {
		return url
	}
}
