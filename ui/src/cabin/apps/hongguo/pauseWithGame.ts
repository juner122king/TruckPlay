import { type MusicPlayer, pauseMusicWithGame } from '../musicWithGame'
import { pausePlayback, resumePlayback, send, sendVolumePercent, skip, useHongguo } from './hongguo'

export const hongguoPlayer: MusicPlayer = {
  id: 'hongguo',
  name: 'hongguo',
  hasMedia: () => Boolean(useHongguo.getState().playback || useHongguo.getState().currentDrama),
  trackTitle: () => {
    const s = useHongguo.getState()
    return s.playback?.title || (s.currentDrama ? `${s.currentDrama.title} · 第${s.currentEpisode}集` : null)
  },
  playingHere: () => Boolean(useHongguo.getState().playing),
  pauseHere: pausePlayback,
  resumeHere: resumePlayback,
  volume: () => {
    const { volume, muted } = useHongguo.getState()
    return muted ? 0 : Math.max(0, Math.min(1, volume / 100))
  },
  sendVolume: (share) => send({ action: 'volume', percent: Math.round(Math.max(0, Math.min(1, share)) * 100) }),
  setVolume: (share) => sendVolumePercent(Math.round(Math.max(0, Math.min(1, share)) * 100)),
  skip: (direction) => skip(direction),
  subscribe: (changed) =>
    useHongguo.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export function pauseHongguoWithGame(): () => void {
  return pauseMusicWithGame(hongguoPlayer)
}
