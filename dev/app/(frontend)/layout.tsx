import type { ReactNode } from 'react'

export const metadata = { title: 'payload-video-streaming examples' }

/**
 * @description Root layout for the frontend example routes (the admin has its own in
 * app/(payload)).
 */
export default function FrontendLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body
				style={{
					font: '16px/1.5 system-ui, sans-serif',
					margin: '0 auto',
					maxWidth: 960,
					padding: 24,
				}}
			>
				{children}
			</body>
		</html>
	)
}
