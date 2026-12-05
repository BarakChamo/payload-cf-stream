'use client'

import { Pill } from '@payloadcms/ui'
import React from 'react'

import './styles.css'
import { statusText, statusTone } from './format.js'
import { useT } from './useT.js'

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
export function StatusPill({
	children,
	status,
	testId,
	tone,
}: {
	children?: React.ReactNode
	status?: null | string
	testId?: string
	tone?: keyof typeof PILL_STYLE
}): React.JSX.Element {
	const t = useT()
	return (
		<span data-testid={testId} style={{ display: 'inline-flex' }}>
			<Pill pillStyle={PILL_STYLE[tone ?? statusTone(status)]} size="small">
				{children ?? statusText(t, status)}
			</Pill>
		</span>
	)
}
