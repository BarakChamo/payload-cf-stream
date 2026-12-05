'use client'

import React from 'react'

import './styles.css'

/** @description A thin progress bar; `value` in percent. */
export function Progress({ label, value }: { label: string; value: number }): React.JSX.Element {
	const pct = Math.max(0, Math.min(100, value))
	return (
		<div
			aria-label={label}
			aria-valuemax={100}
			aria-valuemin={0}
			aria-valuenow={Math.round(pct)}
			className="pvs-progress"
			// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a styled bar (admin design tokens); <progress> renders differently per browser
			role="progressbar"
		>
			<div className="pvs-progress__bar" style={{ width: `${pct}%` }} />
		</div>
	)
}
