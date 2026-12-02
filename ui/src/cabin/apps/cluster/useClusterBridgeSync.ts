import { useEffect } from 'react'
import { type ClusterMediaSnapshot, type ClusterNavSnapshot, isInHost, postToHost } from '../../../shared/host'
import { useBilibili } from '../bilibili/bilibili'
import { useDouyin } from '../douyin/douyin'
import { useHongguo } from '../hongguo/hongguo'
import { currentTrack as currentAppleTrack, useAppleMusic } from '../music/appleMusic'
import { useNetease } from '../netease/netease'
import {
  coverOf as playerCoverOf,
  currentSong as currentPlayerSong,
  nameOf as playerSongName,
  usePlayer,
} from '../player/player'
import { useQqmusic } from '../qqmusic/qqmusic'
import { useXimalaya } from '../ximalaya/ximalaya'
import { useYouTube } from '../youtube/youtube'
import { type NowPlayingSource, shownSource } from '../../dashboard/nowPlaying'
import { useCabin, useLive } from '../../state/store'

const NAV_THROTTLE_MS = 250

/** Quantize remaining navigation distance to suppress 20Hz cross-process chatter while keeping display crisp. */
export function quantizeRemainingDistance(metres: number): number {
  if (!Number.isFinite(metres) || metres <= 0) return 0
  if (metres < 1000) return Math.round(metres / 10) * 10
  if (metres < 10_000) return Math.round(metres / 100) * 100
  return Math.round(metres / 1000) * 1000
}

/** Quantize remaining navigation time (seconds) to 30s buckets. */
export function quantizeRemainingTime(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.round(seconds / 30) * 30
}

function quantizeTurnDistance(metres: number | null): number | null {
  if (metres === null || !Number.isFinite(metres)) return null
  if (metres <= 0) return 0
  if (metres < 300) return Math.round(metres / 5) * 5
  if (metres < 1000) return Math.round(metres / 10) * 10
  return Math.round(metres / 50) * 50
}

function mediaEqual(a: ClusterMediaSnapshot | null, b: ClusterMediaSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.playing === b.playing &&
    a.title === b.title &&
    a.artist === b.artist &&
    a.artwork === b.artwork &&
    a.source === b.source &&
    a.position === b.position &&
    a.duration === b.duration
  )
}

function lanesEqual(a: ClusterNavSnapshot['lanes'], b: ClusterNavSnapshot['lanes']): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const la = a[i]
    const lb = b[i]
    if (la.recommended !== lb.recommended || la.directions.length !== lb.directions.length) return false
    for (let j = 0; j < la.directions.length; j++) {
      if (la.directions[j] !== lb.directions[j]) return false
    }
  }
  return true
}

function navEqual(a: ClusterNavSnapshot | null, b: ClusterNavSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.active === b.active &&
    a.turn === b.turn &&
    a.angle === b.angle &&
    a.roundaboutExit === b.roundaboutExit &&
    a.distanceToTurn === b.distanceToTurn &&
    a.roadName === b.roadName &&
    a.remainingDistance === b.remainingDistance &&
    a.remainingTime === b.remainingTime &&
    a.nextSpeedLimit === b.nextSpeedLimit &&
    a.speedCameraDistance === b.speedCameraDistance &&
    a.speedCameraLimit === b.speedCameraLimit &&
    lanesEqual(a.lanes, b.lanes)
  )
}

/**
 * Pure imperative background bridge that forwards unified Now Playing metadata and active navigation guidance
 * to `cluster.html` through the host bridge. Zero React hooks; attaches store listeners ONLY while inside
 * WebView2 AND `clusterSettings.enabled === true`.
 */
export function startClusterBridgeSync(options?: {
  inHost?: () => boolean
  post?: typeof postToHost
  now?: () => number
}): () => void {
  const checkHost = options?.inHost ?? isInHost
  const send = options?.post ?? postToHost
  const now = options?.now ?? (() => performance.now())

  if (!checkHost()) return () => {}

  let stopListeners: (() => void) | null = null

  const attachBridgeSubscriptions = (): (() => void) => {
    let lastPlayed: NowPlayingSource | null = null
    let lastMedia: ClusterMediaSnapshot | null | undefined
    let lastNav: ClusterNavSnapshot | null | undefined
    let lastNavPostedAt = -Infinity
    let pendingNavTimer: ReturnType<typeof setTimeout> | null = null

    const buildMediaSnapshot = (): ClusterMediaSnapshot | null => {
      const bilibili = useBilibili.getState().playback
      const ximalaya = useXimalaya.getState().playback
      const douyin = useDouyin.getState().playback
      const hongguo = useHongguo.getState().playback
      const netease = useNetease.getState().playback
      const qqmusic = useQqmusic.getState().playback
      const applePlayback = useAppleMusic.getState().playback
      const appleTrack = currentAppleTrack(applePlayback)
      const playerState = usePlayer.getState()
      const playerSong = currentPlayerSong(playerState)
      const playerPlayback = playerState.playback && playerSong ? playerState.playback : null
      const yt = useYouTube.getState()
      const video = yt.current
      const videoPlaying = video !== null && yt.state?.state === 1 && yt.state.video === video.video

      const playing: Record<NowPlayingSource, boolean> = {
        video: videoPlaying,
        bilibili: bilibili?.status === 'playing',
        ximalaya: ximalaya?.status === 'playing',
        douyin: douyin?.status === 'playing',
        hongguo: hongguo?.status === 'playing',
        netease: netease?.status === 'playing',
        qqmusic: qqmusic?.status === 'playing',
        appleMusic: Boolean(applePlayback && appleTrack && applePlayback.playing),
        player: Boolean(playerPlayback?.playing),
      }
      const has: Record<NowPlayingSource, boolean> = {
        video: video !== null,
        bilibili: Boolean(bilibili),
        ximalaya: Boolean(ximalaya),
        douyin: Boolean(douyin),
        hongguo: Boolean(hongguo),
        netease: Boolean(netease),
        qqmusic: Boolean(qqmusic),
        appleMusic: Boolean(applePlayback && appleTrack),
        player: Boolean(playerPlayback),
      }
      const showing = shownSource(playing, has, lastPlayed)
      if (showing !== null && playing[showing]) lastPlayed = showing

      switch (showing) {
        case 'video':
          return video
            ? {
                playing: playing.video,
                title: video.title,
                artist: video.channel,
                artwork: video.thumbnail,
                source: 'YouTube',
                position: 0,
                duration: 0,
              }
            : null
        case 'appleMusic':
          return applePlayback && appleTrack
            ? {
                playing: playing.appleMusic,
                title: appleTrack.name,
                artist: appleTrack.artist,
                artwork: appleTrack.image,
                source: 'Apple Music',
                position: Math.round(applePlayback.position),
                duration: Math.round(applePlayback.duration),
              }
            : null
        case 'netease':
          return netease
            ? {
                playing: playing.netease,
                title: netease.title,
                artist: netease.artist,
                artwork: netease.artwork ?? null,
                source: 'NetEase Music',
                position: Math.round(netease.position),
                duration: Math.round(netease.duration),
              }
            : null
        case 'qqmusic':
          return qqmusic
            ? {
                playing: playing.qqmusic,
                title: qqmusic.title,
                artist: qqmusic.artist,
                artwork: qqmusic.artwork ?? null,
                source: 'QQ Music',
                position: Math.round(qqmusic.position),
                duration: Math.round(qqmusic.duration),
              }
            : null
        case 'bilibili':
          return bilibili
            ? {
                playing: playing.bilibili,
                title: bilibili.title,
                artist: bilibili.artist,
                artwork: bilibili.artwork ?? null,
                source: 'Bilibili',
                position: Math.round(bilibili.position),
                duration: Math.round(bilibili.duration),
              }
            : null
        case 'ximalaya':
          return ximalaya
            ? {
                playing: playing.ximalaya,
                title: ximalaya.title,
                artist: ximalaya.artist,
                artwork: ximalaya.artwork ?? null,
                source: 'Ximalaya',
                position: Math.round(ximalaya.position),
                duration: Math.round(ximalaya.duration),
              }
            : null
        case 'douyin':
          return douyin
            ? {
                playing: playing.douyin,
                title: douyin.title,
                artist: douyin.author ?? douyin.artist,
                artwork: douyin.artwork ?? null,
                source: 'Douyin',
                position: Math.round(douyin.position),
                duration: Math.round(douyin.duration),
              }
            : null
        case 'hongguo':
          return hongguo
            ? {
                playing: playing.hongguo,
                title: hongguo.title,
                artist: hongguo.author ?? hongguo.artist ?? '红果短剧',
                artwork: hongguo.artwork ?? null,
                source: 'Hongguo',
                position: Math.round(hongguo.position),
                duration: Math.round(hongguo.duration),
              }
            : null
        case 'player':
          return playerPlayback && playerSong
            ? {
                playing: playing.player,
                title: playerSongName(playerSong),
                artist: playerSong.artist ?? '',
                artwork: playerCoverOf(playerSong, playerState.posters),
                source: 'Player',
                position: Math.round(playerPlayback.position),
                duration: Math.round(playerPlayback.duration || playerSong.seconds),
              }
            : null
        default:
          return null
      }
    }

    const syncMedia = () => {
      const snapshot = buildMediaSnapshot()
      if (lastMedia !== undefined && mediaEqual(lastMedia, snapshot)) return
      lastMedia = snapshot
      send({ type: 'clusterMedia', data: snapshot })
    }

    const buildNavSnapshot = (): ClusterNavSnapshot | null => {
      const { telemetry, route, routeNext } = useLive.getState()
      const navDist = telemetry?.navigationDistance ?? 0
      const navTime = telemetry?.navigationTime ?? 0
      const active = Boolean(route && route.nodes.length > 0) || navDist > 50
      if (!active) return null

      let turn: string | null = null
      let angle = 0
      let roundaboutExit: number | null = null
      let distanceToTurn: number | null = null
      let lanes: ClusterNavSnapshot['lanes'] = []

      if (route && route.nodes.length > 0) {
        const maneuvers = route.maneuvers
        for (let i = 0; i < maneuvers.length; i++) {
          const m = maneuvers[i]
          if (m.node >= routeNext) {
            turn = m.turn
            angle = m.angle
            roundaboutExit = m.exit
            const curDist = route.distances[Math.min(routeNext, route.distances.length - 1)]
            const manDist = route.distances[Math.min(m.node, route.distances.length - 1)]
            if (typeof curDist === 'number' && typeof manDist === 'number') {
              distanceToTurn = quantizeTurnDistance(Math.max(0, Math.round(curDist - manDist)))
            }
            break
          }
        }
        const laneHints = route.laneHints
        if (laneHints) {
          for (let i = 0; i < laneHints.length; i++) {
            const h = laneHints[i]
            if (routeNext >= h.start && routeNext <= h.end) {
              lanes = h.lanes
              break
            }
          }
        }
      }

      return {
        active: true,
        turn,
        angle,
        roundaboutExit,
        distanceToTurn,
        roadName: null,
        remainingDistance: quantizeRemainingDistance(navDist),
        remainingTime: quantizeRemainingTime(navTime),
        nextSpeedLimit: null,
        speedCameraDistance: null,
        speedCameraLimit: null,
        lanes,
      }
    }

    const flushNav = () => {
      pendingNavTimer = null
      const snap = buildNavSnapshot()
      if (lastNav !== undefined && navEqual(lastNav, snap)) return
      lastNav = snap
      lastNavPostedAt = now()
      send({ type: 'clusterNav', data: snap })
    }

    const scheduleNav = (urgent: boolean) => {
      const elapsed = now() - lastNavPostedAt
      if (urgent || elapsed >= NAV_THROTTLE_MS) {
        if (pendingNavTimer !== null) {
          clearTimeout(pendingNavTimer)
          pendingNavTimer = null
        }
        flushNav()
        return
      }
      if (pendingNavTimer === null) {
        pendingNavTimer = setTimeout(flushNav, Math.max(0, NAV_THROTTLE_MS - elapsed))
      }
    }

    syncMedia()
    flushNav()

    const unsubs = [
      useBilibili.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useXimalaya.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useDouyin.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useHongguo.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useNetease.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useQqmusic.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      useAppleMusic.subscribe((s, p) => {
        if (s.playback !== p.playback) syncMedia()
      }),
      usePlayer.subscribe((s, p) => {
        if (s.playback !== p.playback || s.songs !== p.songs || s.videos !== p.videos || s.posters !== p.posters) {
          syncMedia()
        }
      }),
      useYouTube.subscribe((s, p) => {
        if (s.current !== p.current || s.state !== p.state) syncMedia()
      }),
      useLive.subscribe((s, p) => {
        const routeChanged = s.route !== p.route || s.routeNext !== p.routeNext
        const navChanged =
          s.telemetry?.navigationDistance !== p.telemetry?.navigationDistance ||
          s.telemetry?.navigationTime !== p.telemetry?.navigationTime
        if (!routeChanged && !navChanged) return
        scheduleNav(routeChanged)
      }),
    ]

    return () => {
      if (pendingNavTimer !== null) {
        clearTimeout(pendingNavTimer)
        pendingNavTimer = null
      }
      for (const unsub of unsubs) unsub()
    }
  }

  const syncEnabled = (enabled: boolean) => {
    if (enabled && !stopListeners) {
      stopListeners = attachBridgeSubscriptions()
    } else if (!enabled && stopListeners) {
      stopListeners()
      stopListeners = null
    }
  }

  syncEnabled(useCabin.getState().clusterSettings.enabled)
  const unsubSettings = useCabin.subscribe((s, prev) => {
    if (s.clusterSettings.enabled !== prev.clusterSettings.enabled) {
      syncEnabled(s.clusterSettings.enabled)
    }
  })

  return () => {
    unsubSettings()
    stopListeners?.()
    stopListeners = null
  }
}

/** Backwards-compatible React hook wrapper around `startClusterBridgeSync`. */
export function useClusterBridgeSync(): void {
  useEffect(() => startClusterBridgeSync(), [])
}
