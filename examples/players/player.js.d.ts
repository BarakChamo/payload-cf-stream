// Minimal types for player.js (https://github.com/embedly/player.js), which ships none.
declare module 'player.js' {
  type PlayerEvent = 'ended' | 'error' | 'pause' | 'play' | 'progress' | 'ready' | 'timeupdate'

  export class Player {
    constructor(iframe: HTMLIFrameElement | string)
    getCurrentTime(callback: (seconds: number) => void): void
    getDuration(callback: (seconds: number) => void): void
    getPaused(callback: (paused: boolean) => void): void
    mute(): void
    off(event: PlayerEvent, callback?: (...args: unknown[]) => void): void
    on(event: 'progress' | 'timeupdate', callback: (data: { duration: number; seconds: number }) => void): void
    on(event: PlayerEvent, callback: () => void): void
    pause(): void
    play(): void
    setCurrentTime(seconds: number): void
    setLoop(loop: boolean): void
    setVolume(volume: number): void
    unmute(): void
  }

  const playerjs: { Player: typeof Player }
  export default playerjs
}
