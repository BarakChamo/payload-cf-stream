'use client'

/**
 * @description The sign-in form of the member-upload example, for the `members` auth collection.
 * Refreshes the page once the member is signed in.
 */
import { useRouter } from 'next/navigation.js'
import { useState } from 'react'

export function MemberLogin() {
	const router = useRouter()
	const [error, setError] = useState<null | string>(null)

	const signIn = async (form: FormData) => {
		const res = await fetch('/api/members/login', {
			body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			method: 'POST',
		})
		if (res.ok) {
			router.refresh()
		} else {
			setError('Wrong email or password.')
		}
	}

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault()
				void signIn(new FormData(event.currentTarget))
			}}
		>
			<input aria-label="Email" autoComplete="email" name="email" required type="email" />
			<input
				aria-label="Password"
				autoComplete="current-password"
				name="password"
				required
				type="password"
			/>
			<button type="submit">Sign in</button>
			{error === null ? null : <p role="alert">{error}</p>}
		</form>
	)
}
