'use client'

import React from 'react'

import { formatDuration } from './format.js'

/** @description List-view cell for `duration`: `1:05` instead of `65`. */
export const DurationCell: React.FC<{ cellData?: unknown }> = ({ cellData }) =>
	typeof cellData === 'number' ? <span>{formatDuration(cellData)}</span> : <span>—</span>
