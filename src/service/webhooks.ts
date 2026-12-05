import type { PayloadRequest } from 'payload'

import type { VideoProvider, WebhookEvent } from '../core/provider.js'
import type { VideoService } from '../service.js'
import type { WebhookHealth, WebhookStatus } from '../types.js'
import { configUrls, filled, httpError, PKG, refOf, trimSlashes } from './shared.js'
import { fetchAsset, markMissing } from './sync.js'

/**
 * @description How many webhook delivery ids are remembered (per provider) to drop duplicate
 * deliveries.
 */
const WEBHOOK_DEDUPE_SIZE = 1000

const WEBHOOK_STATUS_KV_PREFIX = 'payload-video-streaming:webhook:'

/**
 * @description Remembers the latest delivery and rejection per provider (Payload's KV store), for
 * `webhookStatus()`.
 */
const recordWebhook = async (
	providerId: string,
	change: Partial<WebhookHealth>,
	req: PayloadRequest,
): Promise<void> => {
	try {
		const key = WEBHOOK_STATUS_KV_PREFIX + providerId
		const previous = (await req.payload.kv.get<WebhookHealth>(key)) ?? {}
		await req.payload.kv.set(key, { ...previous, ...change })
	} catch (error) {
		req.payload.logger.debug({ error, msg: `[${PKG}] could not record webhook status` })
	}
}

/** @description The provider a webhook is for, when it's configured and can take webhooks. */
const webhookProvider = (
	service: VideoService,
	providerId: string,
	req: PayloadRequest,
): { provider: VideoProvider; webhook: NonNullable<VideoProvider['webhook']> } => {
	if (!service.providers.has(providerId)) {
		throw httpError(
			404,
			`Unknown video provider "${providerId}". Configured: ${service.providers.all.map((p) => p.id).join(', ')}`,
		)
	}
	const provider = service.provider(providerId)
	service.providers.require(provider, 'webhooks', provider.capabilities.webhooks)
	const { webhook } = provider
	if (!webhook) {
		const how = provider.webhookSetup ? ` Set ${provider.webhookSetup.secret} to turn it on.` : ''
		req.payload.logger.warn(
			`[${PKG}] received a ${provider.label} webhook, but no webhook secret is configured.${how}`,
		)
		throw httpError(404, `Webhooks are not configured for ${provider.label}.${how}`)
	}
	return { provider, webhook }
}

/** @description Applies one webhook event. Resolves whether a document matched it. */
const applyEvent = async (
	service: VideoService,
	provider: VideoProvider,
	event: WebhookEvent,
	req: PayloadRequest,
): Promise<boolean> => {
	const doc = await service.findDocByAsset(provider.id, event.ref, req)
	if (!doc) {
		return false
	}
	const asset =
		event.asset ??
		(await fetchAsset(service, provider, { ...doc, ...refOf({ ...doc, ...event.ref }) }, req))
	if (asset) {
		await service.applyAsset(provider, asset, req, doc, event.ref)
	} else if (asset === null && doc.status !== 'error') {
		// Deleted at the provider (e.g. in its dashboard): settled videos aren't re-checked otherwise.
		await markMissing(service, provider, doc, req)
	}
	return true
}

/** @description Adds a delivery id, forgetting the oldest beyond `WEBHOOK_DEDUPE_SIZE`. */
const remember = (seen: Set<string>, eventId: string): void => {
	seen.add(eventId)
	const [oldest] = seen
	if (seen.size > WEBHOOK_DEDUPE_SIZE && oldest !== undefined) {
		seen.delete(oldest)
	}
}

export const handleWebhook = async (
	service: VideoService,
	seenWebhookEvents: Map<string, Set<string>>,
	webhook: { input: { headers: Headers; rawBody: string }; providerId: string },
	req: PayloadRequest,
): Promise<{ matched: boolean }> => {
	const { provider, webhook: handler } = webhookProvider(service, webhook.providerId, req)
	const result = await handler.handle(webhook.input)
	if (!result.ok) {
		const hint =
			result.status === 401 && provider.webhookSetup
				? ` Check that ${provider.webhookSetup.secret} is ${provider.webhookSetup.secretLocation}.`
				: ''
		req.payload.logger.warn(`[${PKG}] rejected ${provider.id} webhook: ${result.reason}.${hint}`)
		await recordWebhook(
			provider.id,
			{
				lastRejection: {
					at: new Date().toISOString(),
					reason: result.reason,
					status: result.status,
				},
			},
			req,
		)
		throw httpError(
			result.status,
			result.status === 401 ? 'Invalid webhook signature' : result.reason,
		)
	}
	let matched = false
	const seen = seenWebhookEvents.get(provider.id) ?? new Set<string>()
	seenWebhookEvents.set(provider.id, seen)
	for (const event of result.events) {
		const { eventId } = event
		if (!filled(eventId) || !seen.has(eventId)) {
			if (await applyEvent(service, provider, event, req)) {
				matched = true
			}
			// Only once applied: if applying throws, the provider's retry of this event must not be skipped.
			if (filled(eventId)) {
				remember(seen, eventId)
			}
		}
	}
	await recordWebhook(provider.id, { lastDelivery: { at: new Date().toISOString(), matched } }, req)
	return { matched }
}

export const webhookStatus = async (
	service: VideoService,
	req: PayloadRequest,
	baseUrl?: string,
): Promise<WebhookStatus[]> => {
	const { api, serverURL } = configUrls(req.payload)
	const origin = trimSlashes(baseUrl ?? serverURL)
	return Promise.all(
		service.providers.all.map(async (provider): Promise<WebhookStatus> => {
			const url = `${origin}${api}/${service.collectionSlug}/webhook/${provider.id}`
			const health = await req.payload.kv
				.get<WebhookHealth>(WEBHOOK_STATUS_KV_PREFIX + provider.id)
				.catch(() => null)
			return {
				configured: Boolean(provider.webhook),
				label: provider.label,
				provider: provider.id,
				setup: provider.webhookSetup
					? {
							...provider.webhookSetup,
							steps: provider.webhookSetup.steps.map((step) => step.replaceAll('{url}', url)),
						}
					: undefined,
				supported: provider.capabilities.webhooks,
				url,
				...health,
			}
		}),
	)
}
