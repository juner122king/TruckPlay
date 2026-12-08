import { useEffect } from 'react'
import {
  type ClusterMediaSnapshot,
  type ClusterNavSnapshot,
  computeClusterMediaPosition,
  isInHost,
  postToHost,
} from '../../../shared/host'
import { currentTrack as currentAppleTrack, positionOf as applePositionOf, useAppleMusic } from '../music/appleMusic'
import { positionOf as neteasePositionOf, useNetease } from '../netease/netease'
import {
  coverOf as playerCoverOf,
  currentSong as currentPlayerSong,
  isVideoPlayback,
  nameOf as playerSongName,
  positionOf as playerPositionOf,
  usePlayer,
} from '../player/player'
import { positionOf as qqmusicPositionOf, useQqmusic } from '../qqmusic/qqmusic'
import { positionOf as ximalayaPositionOf, useXimalaya } from '../ximalaya/ximalaya'
import { useCabin, useLive } from '../../state/store'

const NAV_THROTTLE_MS = 250
const MEDIA_DRIFT_TOLERANCE_SEC = 0.75
const MEDIA_PAUSED_TOLERANCE_SEC = 0.25

/**
 * Only music & audio apps are surfaced on the digital instrument cluster (video apps such as YouTube,
 * Bilibili, Douyin, Hongguo, and local Player videos are intentionally excluded).
 */
export const CLUSTER_AUDIO_ORDER = ['netease', 'qqmusic', 'ximalaya', 'appleMusic', 'player'] as const
export type ClusterAudioSource = (typeof CLUSTER_AUDIO_ORDER)[number]

function shownAudioSource(
  playing: Record<ClusterAudioSource, boolean>,
  has: Record<ClusterAudioSource, boolean>,
  last: ClusterAudioSource | null,
): ClusterAudioSource | null {
  return (
    CLUSTER_AUDIO_ORDER.find((each) => playing[each]) ??
    (last !== null && has[last] ? last : undefined) ??
    CLUSTER_AUDIO_ORDER.find((each) => has[each]) ??
    null
  )
}

function roundTenths(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.round(seconds * 10) / 10
}

function normalizeRate(rate: number | undefined): number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : 1
}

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

/**
 * Returns true when `b` represents the same track/state and stays within timeline drift tolerance of `a`,
 * suppressing redundant cross-WebView posts while immediately forwarding seeks, state transitions, and rate changes.
 */
export function clusterMediaEquivalent(a: ClusterMediaSnapshot | null, b: ClusterMediaSnapshot | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.playing !== b.playing ||
    Boolean(a.loading) !== Boolean(b.loading) ||
    Boolean(a.live) !== Boolean(b.live) ||
    normalizeRate(a.rate) !== normalizeRate(b.rate) ||
    a.title !== b.title ||
    a.artist !== b.artist ||
    a.artwork !== b.artwork ||
    a.source !== b.source ||
    Math.abs(a.duration - b.duration) > MEDIA_PAUSED_TOLERANCE_SEC
  ) {
    return false
  }
  if (b.live) return true
  if (!b.playing || b.loading) {
    return Math.abs(a.position - b.position) <= MEDIA_PAUSED_TOLERANCE_SEC
  }
  const at = typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : Date.now()
  const expectedFromA = computeClusterMediaPosition(a, at)
  return Math.abs(expectedFromA - b.position) <= MEDIA_DRIFT_TOLERANCE_SEC
}

/**
 * Samples the active cabin music/audio source with a live-interpolated `position` and Unix epoch `updatedAt` anchor.
 * Returns the snapshot and the active audio source key (for preserving the last-played source when paused).
 */
export function readClusterMediaSnapshot(
  lastPlayed: ClusterAudioSource | null = null,
  perfNow = performance.now(),
  epochNow = Date.now(),
): { snapshot: ClusterMediaSnapshot | null; source: ClusterAudioSource | null } {
  const ximalayaState = useXimalaya.getState()
  const ximalaya = ximalayaState.playback
  const netease = useNetease.getState().playback
  const qqmusic = useQqmusic.getState().playback
  const applePlayback = useAppleMusic.getState().playback
  const appleTrack = currentAppleTrack(applePlayback)
  const playerState = usePlayer.getState()
  const playerSong = currentPlayerSong(playerState)
  const playerPlayback =
    playerState.playback && !isVideoPlayback(playerState.playback) && playerSong ? playerState.playback : null

  const playing: Record<ClusterAudioSource, boolean> = {
    netease: netease?.status === 'playing',
    qqmusic: qqmusic?.status === 'playing',
    ximalaya: ximalaya?.status === 'playing',
    appleMusic: Boolean(applePlayback && appleTrack && applePlayback.playing),
    player: Boolean(playerPlayback && playerPlayback.playing && !playerPlayback.ended),
  }
  const has: Record<ClusterAudioSource, boolean> = {
    netease: Boolean(netease),
    qqmusic: Boolean(qqmusic),
    ximalaya: Boolean(ximalaya),
    appleMusic: Boolean(applePlayback && appleTrack),
    player: Boolean(playerPlayback),
  }
  const showing = shownAudioSource(playing, has, lastPlayed)
  const nextLast = showing !== null && playing[showing] ? showing : lastPlayed

  let snapshot: ClusterMediaSnapshot | null = null
  switch (showing) {
    case 'appleMusic':
      if (applePlayback && appleTrack) {
        snapshot = {
          playing: playing.appleMusic,
          loading: Boolean(applePlayback.loading),
          live: false,
          rate: 1,
          title: appleTrack.name,
          artist: appleTrack.artist,
          artwork: appleTrack.image,
          source: 'Apple Music',
          position: roundTenths(applePositionOf(applePlayback, perfNow)),
          duration: roundTenths(applePlayback.duration),
          updatedAt: epochNow,
        }
      }
      break
    case 'netease':
      if (netease) {
        snapshot = {
          playing: playing.netease,
          loading: netease.status === 'loading',
          live: false,
          rate: 1,
          title: netease.title,
          artist: netease.artist,
          artwork: netease.artwork ?? null,
          source: 'NetEase Music',
          position: roundTenths(neteasePositionOf(netease, perfNow)),
          duration: roundTenths(netease.duration),
          updatedAt: epochNow,
        }
      }
      break
    case 'qqmusic':
      if (qqmusic) {
        snapshot = {
          playing: playing.qqmusic,
          loading: qqmusic.status === 'loading',
          live: false,
          rate: 1,
          title: qqmusic.title,
          artist: qqmusic.artist,
          artwork: qqmusic.artwork ?? null,
          source: 'QQ Music',
          position: roundTenths(qqmusicPositionOf(qqmusic, perfNow)),
          duration: roundTenths(qqmusic.duration),
          updatedAt: epochNow,
        }
      }
      break
    case 'ximalaya':
      if (ximalaya) {
        const live = Boolean(ximalaya.isLive)
        const rate = live ? 1 : normalizeRate(ximalaya.speed ?? ximalayaState.playbackSpeed)
        snapshot = {
          playing: playing.ximalaya,
          loading: ximalaya.status === 'loading',
          live,
          rate,
          title: ximalaya.title,
          artist: ximalaya.artist,
          artwork: ximalaya.artwork ?? null,
          source: ximalaya.owner === 'radio' ? 'Radio' : 'Ximalaya',
          position: live ? 0 : roundTenths(ximalayaPositionOf(ximalaya, perfNow)),
          duration: live ? 0 : roundTenths(ximalaya.duration),
          updatedAt: epochNow,
        }
      }
      break
    case 'player':
      if (playerPlayback && playerSong) {
        snapshot = {
          playing: playing.player,
          loading: Boolean(playerPlayback.loading),
          live: false,
          rate: normalizeRate(playerPlayback.rate),
          title: playerSongName(playerSong),
          artist: playerSong.artist ?? '',
          artwork: playerCoverOf(playerSong, playerState.posters),
          source: 'Player',
          position: roundTenths(playerPositionOf(playerPlayback, perfNow)),
          duration: roundTenths(playerPlayback.duration || playerSong.seconds),
          updatedAt: epochNow,
        }
      }
      break
    default:
      snapshot = null
  }

  return { snapshot, source: nextLast }
}

/**
 * Subscribes to cabin music/audio stores and emits deduplicated `ClusterMediaSnapshot` updates.
 * Shared by both the host bridge (`startClusterBridgeSync`) and the in-cabin `ClusterLivePreview`.
 */
export function subscribeClusterMedia(
  onChange: (snapshot: ClusterMediaSnapshot | null) => void,
  options?: { perfNow?: () => number; epochNow?: () => number },
): () => void {
  const perfNow = options?.perfNow ?? (() => performance.now())
  const epochNow = options?.epochNow ?? (() => Date.now())
  let lastPlayed: ClusterAudioSource | null = null
  let lastMedia: ClusterMediaSnapshot | null | undefined

  const sync = () => {
    const { snapshot, source } = readClusterMediaSnapshot(lastPlayed, perfNow(), epochNow())
    lastPlayed = source
    if (lastMedia !== undefined && clusterMediaEquivalent(lastMedia, snapshot)) return
    lastMedia = snapshot
    onChange(snapshot)
  }

  sync()

  const unsubs = [
    useXimalaya.subscribe((s, p) => {
      if (s.playback !== p.playback || s.playbackSpeed !== p.playbackSpeed) sync()
    }),
    useNetease.subscribe((s, p) => {
      if (s.playback !== p.playback) sync()
    }),
    useQqmusic.subscribe((s, p) => {
      if (s.playback !== p.playback) sync()
    }),
    useAppleMusic.subscribe((s, p) => {
      if (s.playback !== p.playback) sync()
    }),
    usePlayer.subscribe((s, p) => {
      if (s.playback !== p.playback || s.songs !== p.songs || s.posters !== p.posters) sync()
    }),
  ]

  return () => {
    for (const unsub of unsubs) unsub()
  }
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
 * Pure imperative background bridge that forwards unified music/audio Now Playing metadata and active navigation
 * guidance to `cluster.html` through the host bridge. Zero React hooks; attaches store listeners ONLY while inside
 * WebView2 AND `clusterSettings.enabled === true`.
 */
export function startClusterBridgeSync(options?: {
  inHost?: () => boolean
  post?: typeof postToHost
  now?: () => number
  epochNow?: () => number
}): () => void {
  const checkHost = options?.inHost ?? isInHost
  const send = options?.post ?? postToHost
  const now = options?.now ?? (() => performance.now())
  const epochNow = options?.epochNow ?? (() => Date.now())

  if (!checkHost()) return () => {}

  let stopListeners: (() => void) | null = null

  const attachBridgeSubscriptions = (): (() => void) => {
    let lastNav: ClusterNavSnapshot | null | undefined
    let lastNavPostedAt = -Infinity
    let pendingNavTimer: ReturnType<typeof setTimeout> | null = null

    const stopMedia = subscribeClusterMedia(
      (snapshot) => {
        send({ type: 'clusterMedia', data: snapshot })
      },
      { perfNow: now, epochNow },
    )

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

    flushNav()

    const unsubNav = useLive.subscribe((s, p) => {
      const routeChanged = s.route !== p.route || s.routeNext !== p.routeNext
      const navChanged =
        s.telemetry?.navigationDistance !== p.telemetry?.navigationDistance ||
        s.telemetry?.navigationTime !== p.telemetry?.navigationTime
      if (!routeChanged && !navChanged) return
      scheduleNav(routeChanged)
    })

    return () => {
      stopMedia()
      if (pendingNavTimer !== null) {
        clearTimeout(pendingNavTimer)
        pendingNavTimer = null
      }
      unsubNav()
    }
  }

  const syncEnabled = () => {
    const enabled = useCabin.getState().clusterSettings.enabled || Boolean(useLive.getState().clusterStatus?.active)
    if (enabled && !stopListeners) {
      stopListeners = attachBridgeSubscriptions()
    } else if (!enabled && stopListeners) {
      stopListeners()
      stopListeners = null
    }
  }

  syncEnabled()
  const unsubSettings = useCabin.subscribe((s, prev) => {
    if (s.clusterSettings.enabled !== prev.clusterSettings.enabled) {
      syncEnabled()
    }
  })
  const unsubLive = useLive.subscribe((s, prev) => {
    if (Boolean(s.clusterStatus?.active) !== Boolean(prev.clusterStatus?.active)) {
      syncEnabled()
    }
  })

  return () => {
    unsubSettings()
    unsubLive()
    stopListeners?.()
    stopListeners = null
  }
}

/** Backwards-compatible React hook wrapper around `startClusterBridgeSync`. */
export function useClusterBridgeSync(): void {
  useEffect(() => startClusterBridgeSync(), [])
}
