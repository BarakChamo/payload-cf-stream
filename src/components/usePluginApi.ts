'use client'

import { useConfig } from '@payloadcms/ui'
import { useMemo } from 'react'

import { createPluginApi } from './api.js'
import type { PluginApi } from './api.js'

/**
 * @description The parts of the client config read here, as optional: their presence differs across
 * Payload versions.
 */
interface ConfigRoutes {
	config: { routes?: { admin?: string; api?: string }; serverURL?: string }
}

/** @description Resolves the REST API base from the Payload client config (works on v3 and v4). */
export const usePluginApi = (collectionSlug: string): { adminRoute: string; api: PluginApi } => {
	const { config }: ConfigRoutes = useConfig()
	const serverURL = config.serverURL ?? ''
	const apiRoute = config.routes?.api ?? '/api'
	const adminRoute = config.routes?.admin ?? '/admin'
	const api = useMemo(
		() => createPluginApi(`${serverURL}${apiRoute}`, collectionSlug),
		[serverURL, apiRoute, collectionSlug],
	)
	return { adminRoute: `${serverURL}${adminRoute}`, api }
}
