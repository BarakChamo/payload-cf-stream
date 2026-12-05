/**
 * @description Helpers for the unit suites in test/unit (null checks and casts live in
 * test/helpers).
 */
import { typed } from '../helpers/typed.js'

/** @description Parses a response body as `T`. */
export const json = async <T>(res: Response): Promise<T> => typed<T>(await res.json())
