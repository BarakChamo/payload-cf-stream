import { migrateFromCfStream } from '../migrate/cfStream.js'
import { parseMigrateArgs } from './args.js'
import { loadPayload } from './loadPayload.js'

/** Loads the app's Payload config, runs `migrateFromCfStream()` and prints the result. Returns the process exit code. */
export const runMigrateCfStream = async (argv: string[]): Promise<number> => {
  const options = parseMigrateArgs(argv)
  const payload = await loadPayload(options.config)
  try {
    const result = await migrateFromCfStream({
      dryRun: options.dryRun,
      from: options.from,
      payload,
      provider: options.provider,
      to: options.to,
    })
    console.log(JSON.stringify(result, null, 2))
    return 0
  } catch (err) {
    console.error((err as Error).message)
    return 1
  } finally {
    await payload.destroy().catch(() => undefined)
  }
}
