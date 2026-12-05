'use client'

/**
 * @description Building blocks for the admin components: Payload's own Button and Pill (so actions
 * and statuses look like the rest of the admin on Payload 3 and 4), plus notices and progress bars
 * styled with the admin's design tokens (styles.css).
 */
import { Button } from '@payloadcms/ui'
import React from 'react'

import './styles.css'

export { Notice } from './Notice.js'
export { Progress } from './Progress.js'
export { StatusPill } from './StatusPill.js'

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
export function PvsButton({
	'aria-label': ariaLabel,
	children,
	disabled,
	kind = 'secondary',
	onClick,
	testId,
	type = 'button',
}: ButtonProps): React.JSX.Element {
	return (
		<Button
			buttonStyle={kind}
			disabled={disabled}
			extraButtonProps={{
				...(testId !== undefined && testId !== '' ? { 'data-testid': testId } : {}),
				...(ariaLabel !== undefined && ariaLabel !== '' ? { 'aria-label': ariaLabel } : {}),
			}}
			margin={false}
			onClick={onClick}
			size="medium"
			type={type}
		>
			{children}
		</Button>
	)
}

/** @description Renders `code` spans in text (setup text is written for the CLI and docs too). */
export const withCode = (text: string): React.ReactNode => {
	const nodes: React.ReactNode[] = []
	let offset = 0
	for (const part of text.split(/(?<code>`[^`]+`)/u)) {
		nodes.push(
			part.startsWith('`') && part.endsWith('`') ? (
				<code className="pvs-mono" key={offset}>
					{part.slice(1, -1)}
				</code>
			) : (
				part
			),
		)
		offset += part.length
	}
	return nodes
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
