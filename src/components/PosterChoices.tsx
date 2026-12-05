'use client'

import React from 'react'

import { useT } from './useT.js'

/** @description The provider's generated thumbnails, to pick one as the poster (1-based). */
export function PosterChoices({
	choices,
	onChoose,
	selected,
}: {
	choices: string[]
	onChoose: (choice: number) => void
	selected: null | number | undefined
}): React.JSX.Element {
	const t = useT()
	return (
		<div className="pvs-choices">
			{choices.map((src, i) => (
				<button
					aria-label={t('payload-video-streaming:posterThumbnail', { number: i + 1 })}
					aria-pressed={selected === i + 1}
					className="pvs-choice"
					data-testid={`poster-choice-${i + 1}`}
					key={src}
					onClick={() => {
						onChoose(i + 1)
					}}
					type="button"
				>
					<img alt="" className="pvs-thumb" decoding="async" loading="lazy" src={src} />
				</button>
			))}
		</div>
	)
}
