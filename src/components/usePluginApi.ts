'use client'

import { useConfig } from '@payloadcms/ui'
import { useMemo } from 'react'

import { createPluginApi } from './api.js'
import type { PluginApi } from './api.js'

/** @description Resolves the REST API base from the Payload client config (works on v3 and v4). */
export const usePluginApi = (collectionSlug: string): { adminRoute: string; api: PluginApi } => {
	const { config } = useConfig()
	const serverURL = (config as { serverURL?: string }).serverURL ?? ''
	const apiRoute = config.routes?.api ?? '/api'
	const adminRoute = config.routes?.admin ?? '/admin'
	const api = useMemo(
		() => createPluginApi(`${serverURL}${apiRoute}`, collectionSlug),
		[serverURL, apiRoute, collectionSlug],
	)
	return { adminRoute: `${serverURL}${adminRoute}`, api }
}
