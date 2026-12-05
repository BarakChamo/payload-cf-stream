/**
 * @description The message of a caught value: an `Error`'s (or any object's string `message`), else
 * the value as text.
 */
export const errorMessage = (error: unknown): string => {
	if (typeof error === 'object' && error !== null && 'message' in error) {
		const { message } = error
		if (typeof message === 'string') {
			return message
		}
	}
	return String(error)
}
