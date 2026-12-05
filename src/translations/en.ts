import { enCollection } from './enCollection.js'
import { enDocument } from './enDocument.js'

/**
 * @description English admin UI strings, the plugin's default. Keys live under the `payload-video-streaming`
 * namespace (`t('payload-video-streaming:uploadVideo')`). Copy this object to translate the admin
 * into another language, or override single strings, through Payload's `i18n.translations`.
 *
 * Placeholders use Payload's `{{name}}` syntax. Strings with a `{{count}}` take plural forms
 * (`key_one`, `key_other`, …) in languages that need them.
 */
export const en = { ...enCollection, ...enDocument }
