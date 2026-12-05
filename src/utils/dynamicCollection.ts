/**
 * @description Payload's Local API types collection slugs and data from the app's generated types,
 * which can't know the collections the plugin is configured with. The plugin reads and writes them
 * as its own document types (`VideoDoc`, `WatermarkDoc`), so slugs and data pass through untyped;
 * Payload validates the data against the collection's fields.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- runtime-configured collection slugs/data (see above)
export const untyped = (value: unknown): never => value as never

/** @description `create` / `update` data for a collection chosen at runtime (see `untyped`). */
export const dynamicCollectionData = (data: object): never => untyped(data)
