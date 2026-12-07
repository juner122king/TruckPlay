import { type MusicPlayer, pauseMusicWithGame } from '../musicWithGame'
import { applyFadeVolume, pausePlayback, resumePlayback, sendVolume, skip, useBilibili } from './bilibili'

export const bilibiliPlayer: MusicPlayer = {
  id: 'bilibili',
  name: 'bilibili',
  pendingHere: () => {
    const s = useBilibili.getState()
    return Boolean(s.buffering && s.playing)
  },
  hasMedia: () => Boolean(useBilibili.getState().playback || useBilibili.getState().current),
  trackTitle: () => {
    const s = useBilibili.getState()
    return s.playback?.title || s.current?.title || null
  },
  playingHere: () => Boolean(useBilibili.getState().playing),
  pauseHere: pausePlayback,
  resumeHere: resumePlayback,
  volume: () => {
    const { volume, muted } = useBilibili.getState()
    return muted ? 0 : Math.max(0, Math.min(1, volume / 100))
  },
  sendVolume: (share) => applyFadeVolume(share),
  setVolume: (share) => sendVolume(Math.round(Math.max(0, Math.min(1, share)) * 100)),
  skip: (direction) => skip(direction),
  subscribe: (changed) =>
    useBilibili.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export function pauseBilibiliWithGame(): () => void {
  return pauseMusicWithGame(bilibiliPlayer)
}
