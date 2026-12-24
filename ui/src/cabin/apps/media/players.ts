import type { YouTubeState } from '../../../shared/host'
import { useCabin } from '../../state/store'
import {
  applyFadeVolume as applyBiliFadeVolume,
  pausePlayback as pauseBiliPlayback,
  resumePlayback as resumeBiliPlayback,
  sendVolume as sendBiliVolume,
  skip as skipBili,
  useBilibili,
} from '../bilibili/bilibili'
import {
  applyFadeVolume as applyDouyinFadeVolume,
  pauseAutomatically as pauseDouyin,
  resumeAutomatically as resumeDouyin,
  sendVolume as sendDouyinVolume,
  skip as skipDouyin,
  useDouyin,
} from '../douyin/douyin'
import {
  pausePlayback as pauseHongguo,
  resumePlayback as resumeHongguo,
  send as sendHongguo,
  sendVolumePercent as sendHongguoVolume,
  skip as skipHongguo,
  useHongguo,
} from '../hongguo/hongguo'
import {
  appleMusic,
  currentTrack as appleCurrentTrack,
  pauseNow as pauseApple,
  playingNow as applePlayingNow,
  resumeNow as resumeApple,
  setVolume as setAppleVolume,
  skip as skipApple,
  useAppleMusic,
} from '../music/appleMusic'
import {
  isPlaybackPending as isNeteasePending,
  playOrPause as toggleNetease,
  sendVolume as sendNeteaseVolume,
  setVolume as setNeteaseVolume,
  skip as skipNetease,
  useNetease,
} from '../netease/netease'
import {
  currentSong as playerCurrentSong,
  nameOf as playerNameOf,
  pauseNow as pausePlayer,
  playingNow as playerPlayingNow,
  resumeNow as resumePlayer,
  sendVolume as sendPlayerVolume,
  setVolume as setPlayerVolume,
  skip as skipPlayer,
  usePlayer,
} from '../player/player'
import {
  isPlaybackPending as isQqPending,
  playOrPause as toggleQq,
  sendVolume as sendQqVolume,
  setVolume as setQqVolume,
  skip as skipQq,
  useQqmusic,
} from '../qqmusic/qqmusic'
import { send as sendSafari, useSafari } from '../safari/safari'
import {
  pausePlayback as pauseXimalaya,
  playOrPause as toggleXimalaya,
  sendPlaybackVolume as sendXimalayaPlaybackVolume,
  sendVolume as sendXimalayaVolume,
  skip as skipXimalaya,
  useXimalaya,
} from '../ximalaya/ximalaya'
import {
  command as youtubeCommand,
  isLoading as isYouTubeLoading,
  nextVideo,
  play as playYouTube,
  positionNow as youtubePositionNow,
  previousVideo,
  setVolume as setYouTubeVolume,
  useYouTube,
} from '../youtube/youtube'
import type { MusicPlayer } from './types'

function isYouTubePlaying(state: YouTubeState | null): boolean {
  return state !== null && (state.state === 1 || state.state === 3)
}

export const youtubePlayer: MusicPlayer = {
  id: 'youtube',
  name: 'youtube',
  pendingHere: isYouTubeLoading,
  hasMedia: () => useYouTube.getState().current !== null,
  trackTitle: () => useYouTube.getState().current?.title ?? null,
  playingHere: () => isYouTubePlaying(useYouTube.getState().state),
  pauseHere: () => youtubeCommand({ action: 'pause' }),
  resumeHere: () => youtubeCommand({ action: 'play' }),
  volume: () => {
    const { volume, muted } = useYouTube.getState()
    return muted ? 0 : volume / 100
  },
  sendVolume: (share) => youtubeCommand({ action: 'volume', percent: Math.round(share * 100) }),
  setVolume: (share) => setYouTubeVolume(share * 100),
  skip: (direction) => {
    if (!useYouTube.getState().current) return false
    if (direction === 1) {
      const next = nextVideo()
      if (!next) return false
      playYouTube(next, false)
      return true
    }
    const before = previousVideo()
    if (youtubePositionNow() > 5 || !before) youtubeCommand({ action: 'seek', seconds: 0 })
    else playYouTube(before, false)
    return true
  },
  subscribe: (changed) =>
    useYouTube.subscribe((youtube, before) =>
      changed(isYouTubePlaying(youtube.state) && !isYouTubePlaying(before.state)),
    ),
}

export const neteasePlayer: MusicPlayer = {
  id: 'netease',
  name: 'netease',
  pendingHere: () => isNeteasePending(),
  hasMedia: () => Boolean(useNetease.getState().playback),
  trackTitle: () => useNetease.getState().playback?.title || null,
  playingHere: () => Boolean(useNetease.getState().playing),
  pauseHere: () => {
    if (useNetease.getState().playing || isNeteasePending()) toggleNetease()
  },
  resumeHere: () => {
    if (!useNetease.getState().playing && !isNeteasePending()) toggleNetease()
  },
  volume: () => useNetease.getState().volume,
  sendVolume: (share) => sendNeteaseVolume(share),
  setVolume: (share) => setNeteaseVolume(share),
  skip: (direction) => skipNetease(direction),
  subscribe: (changed) =>
    useNetease.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export const qqmusicPlayer: MusicPlayer = {
  id: 'qqmusic',
  name: 'qqmusic',
  pendingHere: () => isQqPending(),
  hasMedia: () => Boolean(useQqmusic.getState().playback),
  trackTitle: () => useQqmusic.getState().playback?.title || null,
  playingHere: () => Boolean(useQqmusic.getState().playing),
  pauseHere: () => {
    if (useQqmusic.getState().playing || isQqPending()) toggleQq()
  },
  resumeHere: () => {
    if (!useQqmusic.getState().playing && !isQqPending()) toggleQq()
  },
  volume: () => useQqmusic.getState().volume,
  sendVolume: (share) => sendQqVolume(share),
  setVolume: (share) => setQqVolume(share),
  skip: (direction) => skipQq(direction),
  subscribe: (changed) =>
    useQqmusic.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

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
  pauseHere: pauseBiliPlayback,
  resumeHere: resumeBiliPlayback,
  volume: () => {
    const { volume, muted } = useBilibili.getState()
    return muted ? 0 : Math.max(0, Math.min(1, volume / 100))
  },
  sendVolume: (share) => applyBiliFadeVolume(share),
  setVolume: (share) => sendBiliVolume(Math.round(Math.max(0, Math.min(1, share)) * 100)),
  skip: (direction) => skipBili(direction),
  subscribe: (changed) =>
    useBilibili.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export const ximalayaPlayer: MusicPlayer = {
  id: 'ximalaya',
  name: 'ximalaya',
  playingHere: () => Boolean(useXimalaya.getState().playing),
  pendingHere: () => useXimalaya.getState().playback?.status === 'loading',
  hasMedia: () => Boolean(useXimalaya.getState().playback),
  trackTitle: () => {
    const p = useXimalaya.getState().playback
    if (!p) return null
    return p.owner === 'radio' ? p.artist || p.title || null : p.title || null
  },
  pauseHere: pauseXimalaya,
  resumeHere: () => {
    if (!useXimalaya.getState().playing) toggleXimalaya()
  },
  volume: () => useXimalaya.getState().volume,
  sendVolume: (share) => sendXimalayaPlaybackVolume(share),
  setVolume: (share) => sendXimalayaVolume(share),
  skip: (direction) => skipXimalaya(direction),
  subscribe: (changed) =>
    useXimalaya.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export const douyinPlayer: MusicPlayer = {
  id: 'douyin',
  name: 'douyin',
  pendingHere: () => {
    const s = useDouyin.getState()
    return Boolean(s.buffering && !s.userPaused)
  },
  hasMedia: () => Boolean(useDouyin.getState().playback || useDouyin.getState().current),
  trackTitle: () => {
    const s = useDouyin.getState()
    return s.current?.title || s.playback?.title || null
  },
  playingHere: () => Boolean(useDouyin.getState().playing),
  pauseHere: () => pauseDouyin(),
  resumeHere: () => resumeDouyin(),
  volume: () => useDouyin.getState().volume,
  sendVolume: (share) => applyDouyinFadeVolume(share),
  setVolume: (share) => sendDouyinVolume(share),
  skip: (direction) => skipDouyin(direction),
  subscribe: (changed) =>
    useDouyin.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export const hongguoPlayer: MusicPlayer = {
  id: 'hongguo',
  name: 'hongguo',
  hasMedia: () => Boolean(useHongguo.getState().playback || useHongguo.getState().currentDrama),
  trackTitle: () => {
    const s = useHongguo.getState()
    return s.playback?.title || (s.currentDrama ? `${s.currentDrama.title} · 第${s.currentEpisode}集` : null)
  },
  playingHere: () => Boolean(useHongguo.getState().playing),
  pauseHere: pauseHongguo,
  resumeHere: resumeHongguo,
  volume: () => {
    const { volume, muted } = useHongguo.getState()
    return muted ? 0 : Math.max(0, Math.min(1, volume / 100))
  },
  sendVolume: (share) => sendHongguo({ action: 'volume', percent: Math.round(Math.max(0, Math.min(1, share)) * 100) }),
  setVolume: (share) => sendHongguoVolume(Math.round(Math.max(0, Math.min(1, share)) * 100)),
  skip: (direction) => skipHongguo(direction),
  subscribe: (changed) =>
    useHongguo.subscribe((state, before) => {
      changed(Boolean(state.playing && !before.playing))
    }),
}

export const appleMusicPlayer: MusicPlayer = {
  id: 'appleMusic',
  name: 'apple music',
  pendingHere: () => Boolean(useAppleMusic.getState().playback?.loading),
  hasMedia: () => Boolean(useAppleMusic.getState().playback),
  trackTitle: () => appleCurrentTrack(useAppleMusic.getState().playback)?.name ?? null,
  playingHere: applePlayingNow,
  pauseHere: pauseApple,
  resumeHere: resumeApple,
  volume: () => useAppleMusic.getState().playback?.volume ?? null,
  sendVolume: (share) => appleMusic({ action: 'volume', percent: Math.round(share * 100) }),
  setVolume: (share) => setAppleVolume(share, true),
  volumeShown: () => {
    const route = useCabin.getState().navigation.route
    const state = useAppleMusic.getState()
    return route.kind === 'app' && route.app === 'music' && state.nowPlaying && state.playback?.volume !== null
  },
  skip: skipApple,
  subscribe: (changed) =>
    useAppleMusic.subscribe((music, before) => {
      const sounding = (playback: typeof music.playback) => Boolean(playback?.playing && !playback.loading)
      changed(sounding(music.playback) && !sounding(before.playback))
    }),
}

export const playerAppPlayer: MusicPlayer = {
  id: 'player',
  name: 'player',
  pendingHere: () => Boolean(usePlayer.getState().playback?.loading),
  hasMedia: () => Boolean(usePlayer.getState().playback),
  trackTitle: () => {
    const song = playerCurrentSong(usePlayer.getState())
    return song ? playerNameOf(song) : null
  },
  playingHere: playerPlayingNow,
  pauseHere: pausePlayer,
  resumeHere: resumePlayer,
  volume: () => usePlayer.getState().volume,
  sendVolume: sendPlayerVolume,
  setVolume: setPlayerVolume,
  skip: skipPlayer,
  subscribe: (changed) =>
    usePlayer.subscribe((state, before) => {
      const sounding = (playback: typeof state.playback) => Boolean(playback?.playing && !playback.loading)
      changed(sounding(state.playback) && !sounding(before.playback))
    }),
}

let safariVolume = 1

export const safariPlayer: MusicPlayer = {
  id: 'safari',
  name: 'safari',
  hasMedia: () => useSafari.getState().playing,
  canSkip: false,
  playingHere: () => useSafari.getState().playing,
  pauseHere: () => sendSafari({ action: 'pause' }),
  resumeHere: () => sendSafari({ action: 'resume' }),
  volume: () => safariVolume,
  sendVolume: (share) => sendSafari({ action: 'level', level: share }),
  setVolume: (share) => {
    safariVolume = Math.min(1, Math.max(0, share))
    sendSafari({ action: 'level', level: safariVolume })
  },
  skip: () => false,
  subscribe: (changed) => useSafari.subscribe((state, before) => changed(state.playing && !before.playing)),
}

/** All cabin multimedia players registered with the central `MediaCoordinator`. */
export const ALL_CABIN_PLAYERS: readonly MusicPlayer[] = [
  youtubePlayer,
  neteasePlayer,
  qqmusicPlayer,
  bilibiliPlayer,
  ximalayaPlayer,
  douyinPlayer,
  hongguoPlayer,
  appleMusicPlayer,
  playerAppPlayer,
  safariPlayer,
]
