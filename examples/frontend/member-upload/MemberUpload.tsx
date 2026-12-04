'use client'

/**
 * The client parts of the member-upload example: a sign-in form for the `members` collection and the
 * plugin's `VideoUploader`, which refreshes the page once a video is ready.
 */
import { useRouter } from 'next/navigation.js'
import { VideoUploader } from 'payload-video-streaming/react'
import { useState } from 'react'

export const MemberLogin = () => {
  const router = useRouter()
  const [error, setError] = useState<null | string>(null)
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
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
      }}
    >
      <input aria-label="Email" autoComplete="email" name="email" required type="email" />
      <input aria-label="Password" autoComplete="current-password" name="password" required type="password" />
      <button type="submit">Sign in</button>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

export const MemberUploadForm = () => {
  const router = useRouter()
  return (
    <VideoUploader
      // Mirrors `upload.maxFileSize`, so oversized files are refused before uploading.
      maxFileSize={2 * 1024 ** 3}
      // Refresh the list as soon as the upload is in, and again when it's ready.
      onReady={() => router.refresh()}
      onUploaded={() => router.refresh()}
      // This app has no webhooks in development, so ask the provider while waiting. With webhooks
      // (or `syncPendingTask`) configured, leave it off.
      sync
    />
  )
}
