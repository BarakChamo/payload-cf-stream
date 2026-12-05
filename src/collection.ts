import type {
  PayloadRequest,
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  CollectionBeforeChangeHook,
  CollectionConfig,
  Field,
  FieldHook,
} from 'payload'

import type { VideoService } from './service.js'
import type { ResolvedModeration, ResolvedOwnership, VideoDoc, VideoStatusChangeArgs } from './types.js'

import type { ClientProviderInfo, ProviderCapabilities } from './core/provider.js'

import { clientProviderInfo, posterCapabilities } from './core/provider.js'
import { VIDEO_STATUSES } from './core/status.js'
import { buildEndpoints } from './endpoints/index.js'
import { SKIP_SYNC_CONTEXT_KEY } from './service.js'
import { i18nLabel as l, type LooseT, STATUS_KEYS, translate } from './translations/index.js'
import { resolveImageUrl } from './utils/imageUrl.js'
import { payloadMajorVersion } from './utils/version.js'

const PKG = 'payload-video-streaming'

const readOnly = { readOnly: true } as const

/** Props the admin components need: the collection and what each configured provider supports. */
export const adminClientProps = (
  service: VideoService,
): { collectionSlug: string; defaultProvider?: string; providers: ClientProviderInfo[]; watermarks: boolean } => ({
  collectionSlug: service.collectionSlug,
  defaultProvider: service.providers.defaultId,
  // Uploaders offer a watermark choice (for providers that support watermarks).
  watermarks: Boolean(service.options.watermarks),
  // The admin sees stats and audio tracks only where they're served (plugin options), not just where the provider has them.
  providers: service.providers.all.map((p) => {
    const info = clientProviderInfo(p)
    return {
      ...info,
      capabilities: {
        ...info.capabilities,
        audioTracks: service.audioTracksEnabled(p) ? info.capabilities.audioTracks : (false as const),
        stats: service.statsEnabled(p) ? info.capabilities.stats : (false as const),
      },
    }
  }),
})

/** `provider:assetId`, unique, so the same asset can't be tracked twice (works on every database adapter). */
const assetKeyHook: FieldHook = ({ data, originalDoc, value }) => {
  const doc = { ...(originalDoc as Partial<VideoDoc> | undefined), ...(data as Partial<VideoDoc> | undefined) }
  return doc.provider && doc.assetId ? `${doc.provider}:${doc.assetId}` : value
}

/**
 * What the provider of a document supports, for fields that only some providers can edit. Unknown or
 * unconfigured providers (and calls without a document) count as supporting everything.
 */
const supports =
  (service: VideoService, check: (caps: ProviderCapabilities) => boolean) =>
  (doc: unknown): boolean => {
    const id = (doc as null | Partial<VideoDoc> | undefined)?.provider ?? service.providers.defaultId
    return !id || !service.providers.has(id) || check(service.providers.get(id).capabilities)
  }

type FieldUser = null | undefined | { collection?: string; id: number | string }

const ownerField = (ownership: ResolvedOwnership): Field => {
  /** Set from the uploader on create; only `canAssign` users (or server code without a user) change it. */
  const hook: FieldHook = async ({ operation, originalDoc, req, value }) => {
    if (operation !== 'create' && operation !== 'update') {
      return value
    }
    const user = req.user as FieldUser
    if (!user) {
      return value ?? (operation === 'update' ? (originalDoc as Record<string, unknown> | undefined)?.[ownership.field] : null) ?? null
    }
    const canAssign = await ownership.canAssign({ req })
    if (operation === 'update') {
      return canAssign ? value : ((originalDoc as Record<string, unknown> | undefined)?.[ownership.field] ?? null)
    }
    if (canAssign && value !== undefined && value !== null && value !== '') {
      return value
    }
    return !user.collection || user.collection === ownership.relationTo ? user.id : null
  }
  return {
    name: ownership.field,
    type: 'relationship',
    access: { update: ({ req }) => !req.user || ownership.canAssign({ req }) },
    admin: { description: l('payload-video-streaming:descOwner'), position: 'sidebar' },
    hooks: { beforeChange: [hook] },
    index: true,
    // A renamed field keeps Payload's label from its name.
    ...(ownership.field === 'owner' ? { label: l('payload-video-streaming:fieldOwner') } : {}),
    relationTo: ownership.relationTo,
  } as Field
}

const moderationField = (moderation: ResolvedModeration): Field => {
  /** New videos get `defaultStatus`; only moderators (or server code without a user) change it. */
  const hook: FieldHook = async ({ operation, originalDoc, req, value }) => {
    if (operation !== 'create' && operation !== 'update') {
      return value
    }
    const canModerate = !req.user || (await moderation.canModerate({ req }))
    const previous = (originalDoc as Record<string, unknown> | undefined)?.[moderation.field]
    if (operation === 'update') {
      return canModerate ? (value ?? previous ?? null) : (previous ?? null)
    }
    return canModerate && value ? value : await moderation.defaultStatus({ canModerate, req })
  }
  return {
    name: moderation.field,
    type: 'select',
    access: { update: ({ req }) => !req.user || moderation.canModerate({ req }) },
    admin: { description: l('payload-video-streaming:descModeration'), position: 'sidebar' },
    hooks: { beforeChange: [hook] },
    index: true,
    ...(moderation.field === 'moderation' ? { label: l('payload-video-streaming:fieldModeration') } : {}),
    options: [
      { label: l('payload-video-streaming:moderationPending'), value: 'pending' },
      { label: l('payload-video-streaming:moderationApproved'), value: 'approved' },
      { label: l('payload-video-streaming:moderationRejected'), value: 'rejected' },
    ],
  } as Field
}

/**
 * Resolves `poster.image` to an absolute URL in `poster.imageUrl`, so reads need no lookup and
 * providers that fetch the image (Bunny) get a URL. Runs in the collection's `beforeChange`, before the
 * settings are pushed to the provider.
 */
const resolvePosterImage = async (service: VideoService, poster: VideoDoc['poster'], req: PayloadRequest): Promise<null | string> => {
  const imageCollection = service.options.poster.imageCollection
  if (!imageCollection || poster?.mode !== 'image') {
    return null
  }
  return resolveImageUrl(imageCollection, poster.image, req)
}

/** The provider's poster support for a document (the default provider for new documents). */
const posterSupport = (service: VideoService, doc: unknown) => {
  const id = (doc as null | Partial<VideoDoc> | undefined)?.provider ?? service.providers.defaultId
  const provider = id && service.providers.has(id) ? service.providers.get(id) : undefined
  return provider ? posterCapabilities(provider.capabilities) : { animatedPoster: 'clip' as const, posterFrame: 'time' as const, storyboard: false as const }
}

const POSTER_MODES = [
  { label: l('payload-video-streaming:posterModeFrame'), value: 'frame' },
  { label: l('payload-video-streaming:posterModeAnimated'), value: 'animated' },
  { label: l('payload-video-streaming:posterModeImage'), value: 'image' },
] as const

/**
 * The poster: a frame (`thumbnailTime`, or one of the provider's generated thumbnails), an animated
 * clip, or an image from `poster.imageCollection`. The picker above the fields sets them.
 */
const posterSection = (service: VideoService, enabled: boolean, clientProps: ReturnType<typeof adminClientProps>): Field => {
  const imageCollection = service.options.poster.imageCollection
  const mode = (data: unknown) => ((data as null | Partial<VideoDoc>)?.poster?.mode ?? 'frame') as string
  const validateMode = (value: unknown, { data, req }: { data: unknown; req?: { t?: unknown } }) => {
    const t = req?.t as LooseT | undefined
    if (value !== undefined && value !== null && !POSTER_MODES.some((m) => m.value === value)) {
      return translate(t, 'payload-video-streaming:validatePosterMode', { mode: String(value) })
    }
    const support = posterSupport(service, data)
    if (value === 'animated' && !support.animatedPoster) {
      return translate(t, 'payload-video-streaming:validatePosterAnimated')
    }
    if (value === 'image' && !imageCollection) {
      return translate(t, 'payload-video-streaming:validatePosterImage')
    }
    return true
  }
  return {
    type: 'collapsible',
    admin: { condition: (data) => Boolean(data?.assetId), initCollapsed: false },
    fields: [
      ...(enabled
        ? ([
            {
              name: 'posterPicker',
              type: 'ui',
              admin: { components: { Field: { clientProps: { ...clientProps, imageCollection }, path: `${PKG}/client#PosterPicker` } } },
            },
          ] as Field[])
        : []),
      {
        name: 'poster',
        type: 'group',
        admin: { hideGutter: true },
        fields: [
          {
            name: 'mode',
            type: 'select',
            // Set by the picker's tabs.
            admin: { hidden: true },
            defaultValue: 'frame',
            options: imageCollection ? [...POSTER_MODES] : POSTER_MODES.filter((m) => m.value !== 'image'),
            validate: validateMode as never,
          },
          {
            name: 'choice',
            type: 'number',
            // Set by the picker's thumbnail grid.
            admin: { hidden: true },
            label: l('payload-video-streaming:fieldThumbnail'),
            max: 5,
            min: 1,
          },
          {
            type: 'row',
            fields: [
              {
                name: 'clipStart',
                type: 'number',
                admin: {
                  condition: (data) => mode(data) === 'animated' && posterSupport(service, data).animatedPoster === 'clip',
                  description: l('payload-video-streaming:descSeconds'),
                  step: 0.1,
                },
                label: l('payload-video-streaming:fieldClipStart'),
                min: 0,
              },
              {
                name: 'clipDuration',
                type: 'number',
                admin: {
                  condition: (data) => mode(data) === 'animated' && posterSupport(service, data).animatedPoster === 'clip',
                  description: l('payload-video-streaming:descClipLength'),
                  step: 0.5,
                },
                defaultValue: 3,
                label: l('payload-video-streaming:fieldClipLength'),
                max: 10,
                min: 1,
              },
            ],
          },
          ...(imageCollection
            ? ([
                {
                  name: 'image',
                  type: 'upload',
                  admin: { condition: (data: unknown) => mode(data) === 'image' },
                  label: l('payload-video-streaming:fieldImage'),
                  relationTo: imageCollection,
                },
              ] as Field[])
            : []),
          // The image's absolute URL, resolved when the video is saved (see `resolvePosterImage`).
          { name: 'imageUrl', type: 'text', admin: { hidden: true } },
        ],
        label: false,
      },
      {
        name: 'thumbnailTime',
        type: 'number',
        admin: {
          condition: (data) => mode(data) === 'frame' && posterSupport(service, data).posterFrame === 'time',
          description: l('payload-video-streaming:descFrameTime'),
          step: 0.1,
        },
        label: l('payload-video-streaming:fieldFrameTime'),
        min: 0,
      },
    ],
    label: l('payload-video-streaming:sectionPoster'),
  } as Field
}

/** Fields managed by the providers (kept in sync by the plugin). */
const buildFields = (service: VideoService, enabled: boolean): Field[] => {
  const clientProps = adminClientProps(service)
  const perVideoSigning = supports(service, (caps) => caps.signedPlayback === 'video')
  const perVideoOrigins = supports(service, (caps) => caps.allowedOrigins)

  const playbackHook: FieldHook = async ({ data, req, siblingData }) => {
    const doc = (siblingData ?? data) as undefined | VideoDoc
    if (!doc?.assetId) {
      return null
    }
    try {
      const allowed = await service.checkExtraAccess(service.options.access.playback, req, doc)
      const playback = await service.getPlayback(doc, { localSigningOnly: true, req, sign: allowed })
      // `access.playback` decides who receives playback URLs, signed or not.
      return allowed ? playback : { ...playback, expiresAt: undefined, signed: false, token: undefined, urls: null }
    } catch (err) {
      req.payload.logger.warn({ err, msg: `[${PKG}] could not build playback URLs for ${doc.assetId}` })
      return null
    }
  }

  const fields: Field[] = [
    { name: 'title', type: 'text', index: true, label: l('payload-video-streaming:fieldTitle') },
    ...(enabled
      ? ([
          {
            name: 'thumbnail',
            type: 'ui',
            admin: {
              components: { Cell: `${PKG}/client#ThumbnailCell`, Field: false },
              disableListColumn: false,
            },
            label: l('payload-video-streaming:fieldPreview'),
          },
          {
            name: 'videoField',
            type: 'ui',
            admin: {
              components: {
                Field: { clientProps, path: `${PKG}/client#VideoField` },
              },
            },
          },
        ] as Field[])
      : []),
    posterSection(service, enabled, clientProps),
    // Audio tracks: an editing tool, so above the stats tables.
    ...(enabled && service.options.audioTracks.enabled && service.providers.all.some((p) => service.audioTracksEnabled(p))
      ? ([
          {
            name: 'audioTracksPanel',
            type: 'ui',
            admin: {
              components: {
                Field: {
                  clientProps: { ...clientProps, sourceCollection: service.options.audioTracks.sourceCollection },
                  path: `${PKG}/client#AudioTracksField`,
                },
              },
              condition: (data) => Boolean(data?.assetId),
            },
          },
        ] as Field[])
      : []),
    // Viewing stats, after the editing tools: long tables shouldn't push them down the page.
    ...(enabled && service.options.stats.enabled && service.options.stats.admin
      ? ([
          {
            name: 'viewingStats',
            type: 'ui',
            admin: {
              components: {
                Field: {
                  clientProps: { ...clientProps, panel: { ...service.options.stats.admin, defaultRange: service.options.stats.defaultRange } },
                  path: `${PKG}/client#VideoStatsField`,
                },
              },
              condition: (data) => Boolean(data?.assetId),
            },
          },
        ] as Field[])
      : []),
    {
      name: 'provider',
      type: 'text',
      admin: { ...readOnly, description: l('payload-video-streaming:descProvider'), position: 'sidebar' },
      ...(service.providers.defaultId ? { defaultValue: service.providers.defaultId } : {}),
      index: true,
      label: l('payload-video-streaming:fieldProvider'),
    },
    ...(service.options.watermarks
      ? ([
          {
            name: 'watermark',
            type: 'relationship',
            // Set by the plugin when the video is uploaded: the watermark is part of the encoded video.
            access: { create: () => false, update: () => false },
            admin: { ...readOnly, description: l('payload-video-streaming:descWatermark'), position: 'sidebar' },
            label: l('payload-video-streaming:fieldWatermark'),
            relationTo: service.options.watermarks.slug,
          },
        ] as Field[])
      : []),
    ...(service.options.ownership ? [ownerField(service.options.ownership)] : []),
    ...(service.options.moderation ? [moderationField(service.options.moderation)] : []),
    {
      name: 'assetId',
      type: 'text',
      admin: { ...readOnly, description: l('payload-video-streaming:descAssetId'), position: 'sidebar' },
      index: true,
      label: l('payload-video-streaming:fieldAssetId'),
    },
    {
      name: 'assetKey',
      type: 'text',
      admin: { hidden: true },
      hooks: { beforeChange: [assetKeyHook] },
      unique: true,
    },
    {
      name: 'status',
      type: 'select',
      admin: { ...readOnly, position: 'sidebar' },
      index: true,
      label: l('payload-video-streaming:fieldStatus'),
      options: VIDEO_STATUSES.map((value) => ({ label: l(STATUS_KEYS[value]), value })),
    },
    {
      name: 'readyToStream',
      type: 'checkbox',
      admin: { ...readOnly, position: 'sidebar' },
      defaultValue: false,
      label: l('payload-video-streaming:fieldReadyToStream'),
    },
    {
      name: 'signedPlayback',
      type: 'checkbox',
      // Read-only: it mirrors the provider's `signedPlayback` setting, the same for all of its videos
      // (editable only for custom providers that sign per video).
      access: { update: ({ doc }) => perVideoSigning(doc) },
      admin: {
        description: l('payload-video-streaming:descSignedPlayback'),
        position: 'sidebar',
      },
      defaultValue: service.options.upload.signedPlayback,
      label: l('payload-video-streaming:fieldSignedPlayback'),
    },
    {
      type: 'collapsible',
      admin: { initCollapsed: true, position: 'sidebar' },
      fields: [
        {
          name: 'duration',
          type: 'number',
          admin: {
            ...readOnly,
            ...(enabled ? { components: { Cell: `${PKG}/client#DurationCell` } } : {}),
            description: l('payload-video-streaming:descSeconds'),
          },
          label: l('payload-video-streaming:fieldDuration'),
        },
        {
          type: 'row',
          fields: [
            { name: 'width', type: 'number', admin: readOnly, label: l('payload-video-streaming:fieldWidth') },
            { name: 'height', type: 'number', admin: readOnly, label: l('payload-video-streaming:fieldHeight') },
          ],
        },
        { name: 'size', type: 'number', admin: { ...readOnly, description: l('payload-video-streaming:descBytes') }, label: l('payload-video-streaming:fieldSize') },
        {
          name: 'progress',
          type: 'number',
          admin: { ...readOnly, description: l('payload-video-streaming:descProgress') },
          label: l('payload-video-streaming:fieldProgress'),
          max: 100,
          min: 0,
        },
        { name: 'playbackId', type: 'text', admin: readOnly, index: true, label: l('payload-video-streaming:fieldPlaybackId') },
        { name: 'uploadId', type: 'text', admin: readOnly, index: true, label: l('payload-video-streaming:fieldUploadId') },
        { name: 'creator', type: 'text', admin: readOnly, label: l('payload-video-streaming:fieldCreator') },
        {
          name: 'uploadedAt',
          type: 'date',
          admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } },
          label: l('payload-video-streaming:fieldUploadedAt'),
        },
        { name: 'readyAt', type: 'date', admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } }, label: l('payload-video-streaming:fieldReadyAt') },
        {
          name: 'lastSyncedAt',
          type: 'date',
          admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } },
          label: l('payload-video-streaming:fieldLastSyncedAt'),
        },
        {
          name: 'error',
          type: 'group',
          admin: readOnly,
          fields: [
            { name: 'code', type: 'text', admin: readOnly, label: l('payload-video-streaming:fieldCode') },
            { name: 'message', type: 'text', admin: readOnly, label: l('payload-video-streaming:fieldMessage') },
          ],
          label: l('payload-video-streaming:fieldError'),
        },
      ],
      label: l('payload-video-streaming:sectionDetails'),
    },
    {
      // Longer settings live in the main column (the sidebar is for short, at-a-glance fields).
      type: 'collapsible',
      admin: { initCollapsed: true },
      fields: [
        {
          name: 'allowedOrigins',
          type: 'text',
          admin: {
            condition: (data) => perVideoOrigins(data),
            description: l('payload-video-streaming:descAllowedOrigins'),
          },
          hasMany: true,
          label: l('payload-video-streaming:fieldAllowedOrigins'),
        },
        {
          name: 'meta',
          type: 'json',
          admin: { description: l('payload-video-streaming:descMeta') },
          label: l('payload-video-streaming:fieldMeta'),
        },
      ],
      label: l('payload-video-streaming:sectionEmbedding'),
    },
    {
      name: 'captions',
      type: 'array',
      admin: { hidden: true },
      fields: [
        { name: 'language', type: 'text', required: true },
        { name: 'label', type: 'text' },
        { name: 'generated', type: 'checkbox' },
        { name: 'status', type: 'text' },
      ],
    },
    {
      name: 'audioTracks',
      type: 'array',
      admin: { hidden: true },
      fields: [
        { name: 'trackId', type: 'text', required: true },
        { name: 'label', type: 'text' },
        { name: 'language', type: 'text' },
        { name: 'isDefault', type: 'checkbox' },
        { name: 'status', type: 'text' },
      ],
    },
    {
      name: 'downloads',
      type: 'group',
      admin: { hidden: true },
      fields: [
        { name: 'mp4', type: 'text' },
        { name: 'mp4Percent', type: 'number' },
        { name: 'audio', type: 'text' },
        { name: 'audioPercent', type: 'number' },
      ],
    },
    {
      name: 'replacedAssetId',
      type: 'text',
      admin: { hidden: true },
      // Previous asset, deleted once its replacement is ready.
    },
    {
      name: 'providerData',
      type: 'json',
      admin: { hidden: true },
      // Raw provider payload from the last sync, for debugging (and Cloudflare's customer-code discovery).
    },
  ]

  if (enabled && service.options.playback.populateOnRead) {
    fields.push({
      name: 'playback',
      type: 'json',
      admin: { hidden: true },
      hooks: { afterRead: [playbackHook] },
      virtual: true,
    })
  }

  return fields
}

/** Builds the videos collection. */
export const buildVideosCollection = (service: VideoService, enabled: boolean): CollectionConfig => {
  /**
   * Pushes edited settings to the provider *before* the database write, so a provider failure aborts
   * the update on every database adapter (with or without transaction support).
   * Only runs for real updates – Payload 4's `validate` operation and plugin-internal writes are skipped.
   */
  const beforeChange: CollectionBeforeChangeHook = async ({ context, data, operation, originalDoc, req }) => {
    if ((operation === 'create' || operation === 'update') && data?.poster && typeof data.poster === 'object') {
      const poster = { ...(originalDoc as VideoDoc | undefined)?.poster, ...data.poster } as NonNullable<VideoDoc['poster']>
      data = { ...data, poster: { ...data.poster, imageUrl: await resolvePosterImage(service, poster, req) } }
    }
    const internal = context?.[SKIP_SYNC_CONTEXT_KEY] || req.context?.[SKIP_SYNC_CONTEXT_KEY]
    // Signing is set by the provider's configuration (`signedPlayback`), the same for all its videos:
    // editors and API clients can't change it per video.
    if (!internal && (operation === 'create' || operation === 'update') && data) {
      const providerId = (data.provider ?? (originalDoc as VideoDoc | undefined)?.provider ?? service.providers.defaultId) as string | undefined
      const provider = providerId && service.providers.has(providerId) ? service.providers.get(providerId) : undefined
      if (provider && provider.capabilities.signedPlayback !== 'video') {
        data = {
          ...data,
          signedPlayback: operation === 'create' || !originalDoc ? service.signedFor(provider) : (originalDoc as VideoDoc).signedPlayback,
        }
      }
    }
    if (operation !== 'update' || !originalDoc || internal) {
      return data
    }
    const next = { ...originalDoc, ...data } as VideoDoc
    const asset = await service.pushSettings(next, originalDoc as VideoDoc, req)
    if (!asset) {
      return data
    }
    return {
      ...data,
      // Some providers answer a change with a new playback id (Mux swaps it to switch signed playback).
      ...(asset.playbackId && asset.playbackId !== next.playbackId ? { playbackId: asset.playbackId } : {}),
      // Keep the provider's latest state (e.g. Bunny's thumbnail file after a poster change).
      ...(asset.providerData ? { providerData: asset.providerData } : {}),
    }
  }

  /** Runs the lifecycle hooks when `status` changes. Their errors are logged, never thrown. */
  const afterChange: CollectionAfterChangeHook = async ({ doc, operation, previousDoc, req }) => {
    const { afterStatusChange, onError, onReady } = service.options.hooks
    if (!afterStatusChange && !onError && !onReady) {
      return doc
    }
    const video = doc as VideoDoc
    const previous = operation === 'create' ? undefined : (previousDoc as undefined | VideoDoc)
    const previousStatus = previous?.status ?? null
    if (!video.status || video.status === previousStatus) {
      return doc
    }
    const args: VideoStatusChangeArgs = { doc: video, previousDoc: previous, previousStatus, req, status: video.status }
    const hooks = [afterStatusChange, video.status === 'ready' ? onReady : undefined, video.status === 'error' ? onError : undefined]
    // Status changes mostly come from the plugin's own silent writes. Their "don't push" flag must not
    // reach writes the hooks make (e.g. a title change), or those would never reach the provider.
    const skipSync = req.context[SKIP_SYNC_CONTEXT_KEY]
    delete req.context[SKIP_SYNC_CONTEXT_KEY]
    try {
      for (const hook of hooks) {
        if (!hook) {
          continue
        }
        try {
          await hook(args)
        } catch (err) {
          req.payload.logger.error({ err, msg: `[${PKG}] a lifecycle hook failed for video ${String(video.id)}` })
        }
      }
    } finally {
      if (skipSync !== undefined) {
        req.context[SKIP_SYNC_CONTEXT_KEY] = skipSync
      }
    }
    return doc
  }

  const afterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
    const video = doc as VideoDoc
    if (!service.options.deleteFromProvider || !video.provider || !service.providers.has(video.provider)) {
      return doc
    }
    const provider = service.providerFor(video)
    if (video.replacedAssetId) {
      await provider.deleteAsset({ assetId: video.replacedAssetId }).catch((err: unknown) => service.recordFailedDelete(provider, video.replacedAssetId!, err, req))
    }
    if (!video.assetId) {
      // An upload that never became an asset (two-step providers such as Mux): cancel it.
      if (video.uploadId) {
        await provider.deleteAsset({ uploadId: video.uploadId }).catch((err: unknown) => {
          req.payload.logger.warn({ err, msg: `[${PKG}] failed to cancel ${provider.label} upload ${video.uploadId}` })
        })
      }
      return doc
    }
    // Another document may still reference the same asset (e.g. after a manual copy).
    const others = await req.payload.count({
      collection: service.collectionSlug as never,
      overrideAccess: true,
      req,
      where: { and: [{ provider: { equals: video.provider } }, { assetId: { equals: video.assetId } }] },
    })
    if (others.totalDocs > 0) {
      return doc
    }
    try {
      await provider.deleteAsset({ assetId: video.assetId, playbackId: video.playbackId, uploadId: video.uploadId })
    } catch (err) {
      // Not retried here: the next `cleanupOrphans()` run deletes it.
      req.payload.logger.error({ err, msg: `[${PKG}] failed to delete ${provider.label} video ${video.assetId}; the next orphan cleanup deletes it` })
      await service.recordFailedDelete(provider, video.assetId, err, req)
    }
    return doc
  }

  const collection: CollectionConfig = {
    slug: service.collectionSlug,
    admin: {
      defaultColumns: enabled ? ['thumbnail', 'title', 'status', 'duration', 'updatedAt'] : ['title', 'status', 'updatedAt'],
      group: service.options.collection?.adminGroup,
      useAsTitle: 'title',
      ...(enabled
        ? {
            components: {
              beforeListTable: [{ clientProps: adminClientProps(service), path: `${PKG}/client#ListUploader` }],
            },
          }
        : {}),
    },
    endpoints: enabled ? buildEndpoints(service) : [],
    fields: buildFields(service, enabled),
    hooks: enabled ? { afterChange: [afterChange], afterDelete: [afterDelete], beforeChange: [beforeChange] } : {},
    labels: { plural: l('payload-video-streaming:collectionPlural'), singular: l('payload-video-streaming:collectionSingular') },
    timestamps: true,
    versions: false,
  }

  // The virtual `playback` field needs these sibling values even when a query uses `select`
  // (e.g. the admin list view only selects visible columns).
  const forced: Record<string, true> = {
    assetId: true,
    downloads: true,
    duration: true,
    playbackId: true,
    provider: true,
    providerData: true,
    readyToStream: true,
    signedPlayback: true,
    status: true,
    ...(enabled && service.options.playback.populateOnRead ? { playback: true } : {}),
  }
  const compat = collection as Record<string, unknown>
  if (payloadMajorVersion() === 3) {
    // Payload 3: static `forceSelect` (an unknown function-valued `select` key would leak to the client config)
    compat.forceSelect = forced
  } else {
    // Payload 4: `select` function (replaces forceSelect). Leave exclusion-style selects untouched.
    compat.select = ({ select }: { select?: Record<string, unknown> }) => {
      if (!select || Object.values(select).some((v) => v === false)) {
        return undefined
      }
      return { ...select, ...forced }
    }
  }

  return collection
}
