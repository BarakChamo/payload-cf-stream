import type { PayloadRequest } from 'payload'

/**
 * The absolute URL of a document in an upload collection (an id, or the document when populated), so
 * providers can fetch it. An editor may only use images they can read; internal writes (no user) aren't
 * limited. Relative URLs (local storage) are made absolute with `serverURL` or the request's origin.
 */
export const resolveImageUrl = async (
  collection: string,
  image: null | number | string | undefined | { id: number | string; url?: null | string },
  req: PayloadRequest,
): Promise<null | string> => {
  if (!image) {
    return null
  }
  const media = (typeof image === 'object'
    ? image
    : await req.payload
        .findByID({
          id: image,
          collection: collection as never,
          depth: 0,
          overrideAccess: !req.user,
          req,
          ...(req.user ? { user: req.user } : {}),
        })
        .catch(() => null)) as null | { url?: null | string }
  const url = media?.url
  if (!url) {
    return null
  }
  if (/^https?:\/\//.test(url)) {
    return url
  }
  const base = req.payload.config.serverURL || (req.url ? new URL(req.url).origin : '')
  return `${base.replace(/\/+$/, '')}${url.startsWith('/') ? '' : '/'}${url}`
}
