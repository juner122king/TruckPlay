import { type MusicPlayer, pauseMusicWithGame } from '../musicWithGame'
import { isPlaybackPending, playOrPause, sendVolume, setVolume, skip, useNetease } from './netease'

export const neteasePlayer: MusicPlayer = {
  id: 'netease',
  name: 'netease',
  pendingHere: () => isPlaybackPending(),
  hasMedia: () => Boolean(useNetease.getState().playback),
  trackTitle: () => useNetease.getState().playback?.title || null,
  playingHere: () => Boolean(useNetease.getState().playing),
  pauseHere: () => {
    if (useNetease.getState().playing || isPlaybackPending()) playOrPause()
  },
  resumeHere: () => {
    if (!useNetease.getState().playing && !isPlaybackPending()) playOrPause()
  },
  volume: () => useNetease.getState().volume,
  sendVolume: (share) => sendVolume(share),
  setVolume: (share) => setVolume(share),
  skip: (direction) => skip(direction),
  subscribe: (changed) =>
    useNetease.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export function pauseNeteaseWithGame(): () => void {
  return pauseMusicWithGame(neteasePlayer)
}
