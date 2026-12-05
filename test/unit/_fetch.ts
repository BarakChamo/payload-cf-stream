/** @description Helpers for fetch test doubles in test/unit. */

/** @description The URL a `fetch` call was made with, whichever form it was passed in. */
export const requestUrl = (input: RequestInfo | URL): string => {
	if (typeof input === 'string') {
		return input
	}
	return input instanceof URL ? input.href : input.url
}
