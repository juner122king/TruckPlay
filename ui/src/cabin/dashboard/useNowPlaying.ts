import { useEffect } from 'react'
import type { MediaAction, MediaSource } from '../../shared/media'
import { command, useYouTube } from '../apps/youtube/youtube'
import {
  playOrPause as playOrPauseBilibili,
  positionOf as positionOfBilibili,
  skip as skipBilibili,
  useBilibili,
  useBilibiliSource,
} from '../apps/bilibili/bilibili'
import {
  playOrPause as playOrPauseXimalaya,
  positionOf as positionOfXimalaya,
  skip as skipXimalaya,
  useXimalaya,
  useXimalayaSource,
} from '../apps/ximalaya/ximalaya'
import { playOrPause as playOrPauseDouyin, useDouyin, useDouyinSource } from '../apps/douyin/douyin'
import { playOrPause as playOrPauseHongguo, useHongguo, useHongguoSource } from '../apps/hongguo/hongguo'
import {
  playOrPause as playOrPauseNetease,
  positionOf as positionOfNetease,
  skip as skipNetease,
  useNetease,
  useNeteaseSource,
} from '../apps/netease/netease'
import {
  playOrPause as playOrPauseQqmusic,
  positionOf as positionOfQqmusic,
  skip as skipQqmusic,
  useQqmusic,
  useQqmusicSource,
} from '../apps/qqmusic/qqmusic'
import {
  playOrPause as playOrPauseAppleMusic,
  positionOf as positionOfAppleMusic,
  skip as skipAppleMusic,
  useAppleMusic,
  useAppleMusicSource,
} from '../apps/music/appleMusic'
import {
  currentSong as currentPlayerSong,
  isVideoPlayback as isPlayerVideo,
  playOrPause as playOrPausePlayer,
  positionOf as positionOfPlayer,
  skip as skipPlayer,
  usePlayer,
  usePlayerSource,
} from '../apps/player/player'
import { setRadioNowPlaying } from '../apps/radio/radio'
import { type AppId, isReleasedApp } from '../state/apps'
import { go } from '../state/store'
import { type NowPlayingSource, shownSource } from './nowPlaying'

/** What Now Playing last showed playing, kept while the screens showing it come and go (nowPlaying.ts). */
let lastPlayed: NowPlayingSource | null = null

export type ActiveVideoWidgetApp = 'youtube' | 'bilibili' | 'douyin' | 'hongguo' | 'player'

export interface MediaProgressSnapshot {
  position: number
  duration: number
}

export type ActiveMediaDescriptor =
  | { kind: 'video'; app: ActiveVideoWidgetApp; playing: boolean }
  | {
      kind: 'audio'
      app: AppId
      source: MediaSource
      artwork: string | null
      readProgress(): MediaProgressSnapshot | null
      onOpen(): void
      onControl(action: MediaAction): void
    }
  | { kind: 'empty' }

function dispatchTransport(action: MediaAction, playPause: () => void, skip: (delta: 1 | -1) => void) {
  if (action === 'playPause') playPause()
  else if (action === 'next') skip(1)
  else if (action === 'previous') skip(-1)
}

function clampProgress(position: number, duration: number): MediaProgressSnapshot | null {
  if (!Number.isFinite(duration) || duration <= 0) return null
  const safePos = Number.isFinite(position) ? Math.max(0, Math.min(duration, position)) : 0
  return { position: safePos, duration }
}

/** What Now Playing shows (`shownSource`): which player, each player's state, and a unified render descriptor. */
export function useNowPlaying() {
  const bilibili = useBilibiliSource()
  const ximalaya = useXimalayaSource()
  const douyin = useDouyinSource()
  const hongguo = useHongguoSource()
  const netease = useNeteaseSource()
  const qqmusic = useQqmusicSource()
  const appleMusic = useAppleMusicSource()
  const player = usePlayerSource()
  const video = useYouTube((store) => store.current)
  const videoPlaying = useYouTube((store) => store.state?.state === 1 && store.state.video === store.current?.video)
  const playing = {
    video: video !== null && videoPlaying,
    bilibili: bilibili?.source.status === 'playing',
    ximalaya: ximalaya?.source.status === 'playing',
    douyin: douyin?.source.status === 'playing',
    hongguo: hongguo?.source.status === 'playing',
    netease: netease?.source.status === 'playing',
    qqmusic: qqmusic?.source.status === 'playing',
    appleMusic: appleMusic?.source.status === 'playing',
    player: player?.source.status === 'playing',
  }
  const has = {
    video: video !== null,
    bilibili: Boolean(bilibili),
    ximalaya: Boolean(ximalaya),
    douyin: Boolean(douyin),
    hongguo: Boolean(hongguo),
    netease: Boolean(netease),
    qqmusic: Boolean(qqmusic),
    appleMusic: Boolean(appleMusic),
    player: Boolean(player),
  }
  const showing = shownSource(playing, has, lastPlayed)
  const showingPlays = showing !== null && playing[showing]
  useEffect(() => {
    if (showing !== null && showingPlays) lastPlayed = showing
  }, [showing, showingPlays])

  const descriptor = resolveDescriptor({
    showing,
    playing,
    bilibili,
    ximalaya,
    douyin,
    hongguo,
    netease,
    qqmusic,
    appleMusic,
    player,
  })

  return {
    showing,
    playing,
    descriptor,
    isVideoPlaying: descriptor.kind === 'video' && descriptor.playing,
    bilibili,
    ximalaya,
    douyin,
    hongguo,
    netease,
    qqmusic,
    appleMusic,
    player,
    video,
  }
}

function resolveDescriptor(state: {
  showing: NowPlayingSource | null
  playing: Record<NowPlayingSource, boolean>
  bilibili: ReturnType<typeof useBilibiliSource>
  ximalaya: ReturnType<typeof useXimalayaSource>
  douyin: ReturnType<typeof useDouyinSource>
  hongguo: ReturnType<typeof useHongguoSource>
  netease: ReturnType<typeof useNeteaseSource>
  qqmusic: ReturnType<typeof useQqmusicSource>
  appleMusic: ReturnType<typeof useAppleMusicSource>
  player: ReturnType<typeof usePlayerSource>
}): ActiveMediaDescriptor {
  switch (state.showing) {
    case 'video':
      return { kind: 'video', app: 'youtube', playing: state.playing.video }
    case 'bilibili':
      if (!state.bilibili) return { kind: 'empty' }
      if (!state.bilibili.audioOnly && state.bilibili.source.controls.playPause) {
        return { kind: 'video', app: 'bilibili', playing: state.playing.bilibili }
      }
      return {
        kind: 'audio',
        app: 'bilibili',
        source: state.bilibili.source,
        artwork: state.bilibili.artwork,
        readProgress: () => {
          const pb = useBilibili.getState().playback
          return pb ? clampProgress(positionOfBilibili(pb, performance.now()), pb.duration) : null
        },
        onOpen: () => {
          useBilibili.setState({ returnToPlayer: true })
          go({ type: 'openApp', app: 'bilibili' })
        },
        onControl: (action) => dispatchTransport(action, playOrPauseBilibili, skipBilibili),
      }
    case 'douyin':
      return state.douyin ? { kind: 'video', app: 'douyin', playing: state.playing.douyin } : { kind: 'empty' }
    case 'hongguo':
      return state.hongguo ? { kind: 'video', app: 'hongguo', playing: state.playing.hongguo } : { kind: 'empty' }
    case 'ximalaya':
      if (!state.ximalaya) return { kind: 'empty' }
      return {
        kind: 'audio',
        app: state.ximalaya.radio || !isReleasedApp('ximalaya') ? 'radio' : 'ximalaya',
        source: state.ximalaya.source,
        artwork: state.ximalaya.artwork,
        readProgress: () => {
          const pb = useXimalaya.getState().playback
          if (!pb || pb.isLive) return null
          return clampProgress(positionOfXimalaya(pb, performance.now()), pb.duration)
        },
        onOpen: () => {
          if (state.ximalaya?.radio || !isReleasedApp('ximalaya')) {
            setRadioNowPlaying(true)
            go({ type: 'openApp', app: 'radio' })
          } else {
            useXimalaya.setState({ nowPlaying: true })
            go({ type: 'openApp', app: 'ximalaya' })
          }
        },
        onControl: (action) => dispatchTransport(action, playOrPauseXimalaya, skipXimalaya),
      }
    case 'netease':
      if (!state.netease) return { kind: 'empty' }
      return {
        kind: 'audio',
        app: 'netease',
        source: state.netease.source,
        artwork: state.netease.artwork,
        readProgress: () => {
          const pb = useNetease.getState().playback
          return pb ? clampProgress(positionOfNetease(pb, performance.now()), pb.duration) : null
        },
        onOpen: () => {
          useNetease.setState({ nowPlaying: true })
          go({ type: 'openApp', app: 'netease' })
        },
        onControl: (action) => dispatchTransport(action, playOrPauseNetease, skipNetease),
      }
    case 'qqmusic':
      if (!state.qqmusic) return { kind: 'empty' }
      return {
        kind: 'audio',
        app: 'qqmusic',
        source: state.qqmusic.source,
        artwork: state.qqmusic.artwork,
        readProgress: () => {
          const pb = useQqmusic.getState().playback
          return pb ? clampProgress(positionOfQqmusic(pb, performance.now()), pb.duration) : null
        },
        onOpen: () => {
          useQqmusic.setState({ nowPlaying: true })
          go({ type: 'openApp', app: 'qqmusic' })
        },
        onControl: (action) => dispatchTransport(action, playOrPauseQqmusic, skipQqmusic),
      }
    case 'appleMusic':
      if (!state.appleMusic) return { kind: 'empty' }
      return {
        kind: 'audio',
        app: 'music',
        source: state.appleMusic.source,
        artwork: state.appleMusic.artwork,
        readProgress: () => {
          const pb = useAppleMusic.getState().playback
          return pb ? clampProgress(positionOfAppleMusic(pb, performance.now()), pb.duration) : null
        },
        onOpen: () => {
          useAppleMusic.setState({ nowPlaying: true })
          go({ type: 'openApp', app: 'music' })
        },
        onControl: (action) => dispatchTransport(action, playOrPauseAppleMusic, skipAppleMusic),
      }
    case 'player':
      if (!state.player) return { kind: 'empty' }
      if (state.player.isVideo) {
        return { kind: 'video', app: 'player', playing: state.playing.player }
      }
      return {
        kind: 'audio',
        app: 'player',
        source: state.player.source,
        artwork: state.player.artwork,
        readProgress: () => {
          const store = usePlayer.getState()
          const pb = store.playback
          if (!pb) return null
          const song = currentPlayerSong(store)
          return clampProgress(positionOfPlayer(pb, performance.now()), pb.duration || song?.seconds || 0)
        },
        onOpen: () => {
          usePlayer.setState({ nowPlaying: true })
          go({ type: 'openApp', app: 'player' })
        },
        onControl: (action) => dispatchTransport(action, playOrPausePlayer, skipPlayer),
      }
    default:
      return { kind: 'empty' }
  }
}

/** Lightweight hook for Dashboard auto-grow logic: true only when a live video widget is actively playing. */
export function useIsDashboardVideoPlaying(): boolean {
  const ytPlaying = useYouTube(
    (store) => store.current !== null && store.state?.state === 1 && store.state.video === store.current.video,
  )
  const biliPlaying = useBilibili((store) => Boolean(store.playing && !store.audioOnly))
  const douyinPlaying = useDouyin((store) => Boolean(store.playing))
  const hongguoPlaying = useHongguo((store) => Boolean(store.playing))
  const playerVideoPlaying = usePlayer((store) => Boolean(store.playback?.playing && isPlayerVideo(store.playback)))
  return ytPlaying || biliPlaying || douyinPlaying || hongguoPlaying || playerVideoPlaying
}

/** The track Now Playing shows, as one line of a list draws it (the Equalizer's): its title, who it's by, its
 * cover, whether it plays, and playing or pausing it; `null`: nothing to show. */
export function useNowPlayingTrack(): {
  title: string
  by: string
  artwork: string | null
  playing: boolean
  playPause: (() => void) | null
} | null {
  const { showing, playing, bilibili, ximalaya, douyin, hongguo, netease, qqmusic, appleMusic, player, video } =
    useNowPlaying()
  const music = (
    item: { source: { title: string; artist: string; controls: { playPause: boolean } }; artwork: string | null },
    playPause: () => void,
    plays: boolean,
  ) => ({
    title: item.source.title,
    by: item.source.artist,
    artwork: item.artwork,
    playing: plays,
    playPause: item.source.controls.playPause ? playPause : null,
  })
  switch (showing) {
    case 'video':
      return video
        ? {
            title: video.title,
            by: video.channel,
            artwork: video.thumbnail,
            playing: playing.video,
            playPause: () => command({ action: playing.video ? 'pause' : 'play' }),
          }
        : null
    case 'bilibili':
      return bilibili ? music(bilibili, playOrPauseBilibili, playing.bilibili) : null
    case 'ximalaya':
      return ximalaya ? music(ximalaya, playOrPauseXimalaya, playing.ximalaya) : null
    case 'douyin':
      return douyin ? music(douyin, playOrPauseDouyin, playing.douyin) : null
    case 'hongguo':
      return hongguo ? music(hongguo, playOrPauseHongguo, playing.hongguo) : null
    case 'netease':
      return netease ? music(netease, playOrPauseNetease, playing.netease) : null
    case 'qqmusic':
      return qqmusic ? music(qqmusic, playOrPauseQqmusic, playing.qqmusic) : null
    case 'appleMusic':
      return appleMusic ? music(appleMusic, playOrPauseAppleMusic, playing.appleMusic) : null
    case 'player':
      return player ? music(player, playOrPausePlayer, playing.player) : null
    default:
      return null
  }
}
