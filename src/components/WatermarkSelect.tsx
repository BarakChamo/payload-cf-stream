'use client'

import React, { useEffect, useState } from 'react'

import type { PluginApi } from './api.js'
import { useT } from './useT.js'

type WatermarkOptions = Awaited<ReturnType<PluginApi['watermarks']>>
type WatermarkValue = null | number | string | undefined

/** @description The `<select>` value of a watermark choice. */
const selectedOption = (value: WatermarkValue, hasDefault: boolean): string => {
	if (value === undefined) {
		return ''
	}
	if (value === null) {
		return hasDefault ? 'none' : ''
	}
	return String(value)
}

/** @description The watermark choice of a `<select>` value. */
const chosenValue = (option: string, options: WatermarkOptions): WatermarkValue => {
	if (option === '') {
		return undefined
	}
	if (option === 'none') {
		return null
	}
	return options.watermarks.find((w) => String(w.id) === option)?.id ?? option
}

/** @description The watermark choice (`''`: the default, `none`: none), once watermarks exist. */
export function WatermarkSelect({
	api,
	onChange,
	value,
}: {
	api: PluginApi
	onChange: (value: WatermarkValue) => void
	value: WatermarkValue
}): React.JSX.Element | null {
	const t = useT()
	const [options, setOptions] = useState<null | WatermarkOptions>(null)
	useEffect(() => {
		api.watermarks().then(setOptions, () => {
			setOptions(null)
		})
	}, [api])
	if (options === null || options.watermarks.length === 0) {
		return null
	}
	const fallback = options.watermarks.find((w) => w.id === options.default)
	return (
		<div className="pvs-stack pvs-stack--tight">
			<label className="pvs-actions">
				<span className="pvs-muted">{t('payload-video-streaming:uploadWatermark')}</span>
				<select
					className="pvs-input"
					data-testid="video-watermark-select"
					onChange={(e) => {
						onChange(chosenValue(e.target.value, options))
					}}
					value={selectedOption(value, fallback !== undefined)}
				>
					<option value="">
						{fallback
							? t('payload-video-streaming:uploadWatermarkDefault', { name: fallback.name })
							: t('payload-video-streaming:uploadWatermarkNone')}
					</option>
					{fallback && (
						<option value="none">{t('payload-video-streaming:uploadWatermarkNone')}</option>
					)}
					{options.watermarks.map((w) => (
						<option key={String(w.id)} value={String(w.id)}>
							{w.name}
						</option>
					))}
				</select>
			</label>
			<span className="pvs-muted">{t('payload-video-streaming:uploadWatermarkHint')}</span>
		</div>
	)
}
