'use client'

import React from 'react'

import './styles.css'

/** @description An inline message: errors (announced to screen readers), warnings and information. */
export function Notice({
	children,
	testId,
	tone = 'info',
}: {
	children: React.ReactNode
	testId?: string
	tone?: 'danger' | 'info' | 'warning'
}): React.JSX.Element {
	return (
		<p
			className={`pvs-notice pvs-notice--${tone}`}
			data-testid={testId}
			role={tone === 'danger' ? 'alert' : undefined}
		>
			{children}
		</p>
	)
}
