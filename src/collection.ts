import type {
  CollectionAfterDeleteHook,
  CollectionBeforeChangeHook,
  CollectionConfig,
  Field,
  FieldHook,
} from 'payload'

import type { CFStreamService } from './service.js'
import type { CFStreamVideoDoc } from './types.js'

import { STREAM_VIDEO_STATES } from './cloudflare/types.js'
import { buildEndpoints } from './endpoints/index.js'
import { SKIP_SYNC_CONTEXT_KEY } from './service.js'
import { payloadMajorVersion } from './utils/version.js'

const PKG = 'payload-cf-stream'

const STATUS_LABELS: Record<string, string> = {
  downloading: 'Downloading',
  error: 'Error',
  inprogress: 'Encoding',
  'live-inprogress': 'Live',
  pendingupload: 'Waiting for upload',
  queued: 'Queued',
  ready: 'Ready',
}

const readOnly = { readOnly: true } as const

/** Fields managed by Cloudflare (kept in sync by the plugin). */
const buildFields = (service: CFStreamService, enabled: boolean): Field[] => {
  const slug = service.collectionSlug
  const clientProps = {
    collectionSlug: slug,
    directUploadMaxBytes: service.options.upload.directUploadMaxBytes,
    tusChunkSize: service.options.upload.tusChunkSize,
  }

  const playbackHook: FieldHook = async ({ data, req, siblingData }) => {
    const doc = (siblingData ?? data) as CFStreamVideoDoc | undefined
    if (!doc?.streamUID) {
      return null
    }
    try {
      const allowed = await service.checkExtraAccess(service.options.access.playback, req, doc)
      return await service.getPlayback(doc, { localSigningOnly: true, sign: allowed })
    } catch (err) {
      req.payload.logger.warn({ err, msg: `[${PKG}] could not build playback URLs for ${doc.streamUID}` })
      return null
    }
  }

  const fields: Field[] = [
    { name: 'title', type: 'text', index: true },
    ...(enabled
      ? ([
          {
            name: 'thumbnail',
            type: 'ui',
            admin: {
              components: { Cell: `${PKG}/client#ThumbnailCell`, Field: false },
              disableListColumn: false,
            },
            label: 'Preview',
          },
        ] as Field[])
      : []),
    ...(enabled
      ? ([
          {
            name: 'cfStreamVideo',
            type: 'ui',
            admin: {
              components: { Field: { clientProps, path: `${PKG}/client#VideoField` } },
            },
          },
        ] as Field[])
      : []),
    {
      name: 'streamUID',
      type: 'text',
      admin: { ...readOnly, description: 'Cloudflare Stream video id', position: 'sidebar' },
      index: true,
      label: 'Stream UID',
      unique: true,
    },
    {
      name: 'status',
      type: 'select',
      admin: { ...readOnly, position: 'sidebar' },
      index: true,
      options: STREAM_VIDEO_STATES.map((value) => ({ label: STATUS_LABELS[value] ?? value, value })),
    },
    {
      name: 'readyToStream',
      type: 'checkbox',
      admin: { ...readOnly, position: 'sidebar' },
      defaultValue: false,
    },
    {
      name: 'requireSignedURLs',
      type: 'checkbox',
      admin: {
        description: 'Only allow playback with a signed token.',
        position: 'sidebar',
      },
      defaultValue: service.options.upload.requireSignedURLs,
      label: 'Require signed URLs',
    },
    {
      name: 'allowedOrigins',
      type: 'text',
      admin: {
        description: 'Hostnames allowed to embed this video (empty = any). e.g. example.com, *.example.com',
        position: 'sidebar',
      },
      hasMany: true,
    },
    {
      name: 'thumbnailTimestampPct',
      type: 'number',
      admin: { description: 'Poster frame position, 0–1 of the duration.', position: 'sidebar', step: 0.01 },
      max: 1,
      min: 0,
    },
    {
      type: 'collapsible',
      admin: { initCollapsed: true, position: 'sidebar' },
      fields: [
        { name: 'duration', type: 'number', admin: { ...readOnly, description: 'Seconds' } },
        {
          type: 'row',
          fields: [
            { name: 'width', type: 'number', admin: readOnly },
            { name: 'height', type: 'number', admin: readOnly },
          ],
        },
        { name: 'size', type: 'number', admin: { ...readOnly, description: 'Bytes' } },
        { name: 'encodingProgress', type: 'number', admin: readOnly, max: 100, min: 0 },
        { name: 'creator', type: 'text', admin: readOnly },
        { name: 'uploadedAt', type: 'date', admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } } },
        { name: 'readyAt', type: 'date', admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } } },
        { name: 'lastSyncedAt', type: 'date', admin: { ...readOnly, date: { pickerAppearance: 'dayAndTime' } } },
        {
          name: 'error',
          type: 'group',
          admin: readOnly,
          fields: [
            { name: 'code', type: 'text', admin: readOnly },
            { name: 'message', type: 'text', admin: readOnly },
          ],
        },
      ],
      label: 'Details',
    },
    {
      name: 'meta',
      type: 'json',
      admin: { description: 'Custom metadata stored on the Cloudflare video.', position: 'sidebar' },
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
      name: 'replacedStreamUID',
      type: 'text',
      admin: { hidden: true },
      // Previous Cloudflare video, deleted once its replacement is ready.
    },
    {
      name: 'cloudflare',
      type: 'json',
      admin: { hidden: true },
      // Raw Cloudflare payload from the last sync, for debugging & customer-code discovery.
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
export const buildVideosCollection = (service: CFStreamService, enabled: boolean): CollectionConfig => {
  /**
   * Pushes edited settings to Cloudflare *before* the database write, so a Cloudflare failure aborts
   * the update on every database adapter (with or without transaction support).
   * Only runs for real updates – Payload 4's `validate` operation and plugin-internal writes are skipped.
   */
  const beforeChange: CollectionBeforeChangeHook = async ({ context, data, operation, originalDoc, req }) => {
    if (operation !== 'update' || !originalDoc || context?.[SKIP_SYNC_CONTEXT_KEY] || req.context?.[SKIP_SYNC_CONTEXT_KEY]) {
      return data
    }
    const next = { ...originalDoc, ...data } as CFStreamVideoDoc
    await service.pushSettings(next, originalDoc as CFStreamVideoDoc)
    return data
  }

  const afterDelete: CollectionAfterDeleteHook = async ({ doc, req }) => {
    const uid = (doc as CFStreamVideoDoc).streamUID
    if (!uid || !service.options.deleteFromCloudflare) {
      return doc
    }
    const replaced = (doc as CFStreamVideoDoc).replacedStreamUID
    if (replaced) {
      await service.client.deleteVideo(replaced).catch(() => undefined)
    }
    // Another document may still reference the same Cloudflare video (e.g. after a manual copy).
    const others = await req.payload.count({
      collection: service.collectionSlug as never,
      overrideAccess: true,
      req,
      where: { streamUID: { equals: uid } },
    })
    if (others.totalDocs > 0) {
      return doc
    }
    try {
      await service.client.deleteVideo(uid)
    } catch (err) {
      req.payload.logger.error({ err, msg: `[${PKG}] failed to delete Cloudflare video ${uid}` })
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
              beforeListTable: [
                {
                  clientProps: {
                    collectionSlug: service.collectionSlug,
                    directUploadMaxBytes: service.options.upload.directUploadMaxBytes,
                    tusChunkSize: service.options.upload.tusChunkSize,
                  },
                  path: `${PKG}/client#ListUploader`,
                },
              ],
            },
          }
        : {}),
    },
    endpoints: enabled ? buildEndpoints(service) : [],
    fields: buildFields(service, enabled),
    hooks: enabled ? { afterDelete: [afterDelete], beforeChange: [beforeChange] } : {},
    labels: { plural: 'Videos', singular: 'Video' },
    timestamps: true,
    versions: false,
  }

  // The virtual `playback` field needs these sibling values even when a query uses `select`
  // (e.g. the admin list view only selects visible columns).
  const forced: Record<string, true> = {
    cloudflare: true,
    downloads: true,
    duration: true,
    readyToStream: true,
    requireSignedURLs: true,
    status: true,
    streamUID: true,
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
