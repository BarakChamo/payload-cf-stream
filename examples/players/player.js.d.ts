// Minimal types for player.js (https://github.com/embedly/player.js), which ships none.
declare module 'player.js' {
	type PlayerEvent = 'ended' | 'error' | 'pause' | 'play' | 'progress' | 'ready' | 'timeupdate'

	export class Player {
		public constructor(iframe: HTMLIFrameElement | string)
		public getCurrentTime(callback: (seconds: number) => void): void
		public getDuration(callback: (seconds: number) => void): void
		public getPaused(callback: (paused: boolean) => void): void
		public mute(): void
		public off(event: PlayerEvent, callback?: (...args: unknown[]) => void): void
		public on(
			event: 'progress' | 'timeupdate',
			callback: (data: { duration: number; seconds: number }) => void,
		): void
		public on(event: PlayerEvent, callback: () => void): void
		public pause(): void
		public play(): void
		public setCurrentTime(seconds: number): void
		public setLoop(loop: boolean): void
		public setVolume(volume: number): void
		public unmute(): void
	}

	const playerjs: { Player: typeof Player }
	export default playerjs
}
