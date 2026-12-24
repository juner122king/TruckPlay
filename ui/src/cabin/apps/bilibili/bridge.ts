import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  type BilibiliAnswers,
  type BilibiliCommand,
  type BilibiliPlayback,
  type BilibiliQuestion,
  type BilibiliVideo,
  isInHost,
  postToHost,
} from '../../../shared/host'
import type { MediaSource } from '../../../shared/media'
import { useBilibili, WATCHED_KEPT } from './store'
import type { BilibiliProfile, BilibiliState, BilibiliWatched } from './types'
import { clearFeedCache } from './usePaginatedFeed'

const ANSWER_MS = 15000

const isPlaceholderTitle = (t?: string) => !t || t === '正在直播' || t === '哔哩哔哩直播' || t === '哔哩哔哩视频'
const isPlaceholderAuthor = (a?: string) => !a || a === '主播' || a === 'UP主'

let shows = 0
export function getShowsCount(): number {
  return shows
}

export function send(command: BilibiliCommand): void {
  if (command.action === 'show') shows++
  if (isInHost()) postToHost({ type: 'bilibili', command })
}

export function followArea(place: () => void, element?: Element): () => void {
  place()
  const resized = new ResizeObserver(() => place())
  const area = document.querySelector('.carplay')
  if (area) resized.observe(area)
  if (element) resized.observe(element)
  window.addEventListener('resize', place)
  return () => {
    resized.disconnect()
    window.removeEventListener('resize', place)
  }
}

let questionId = 0
const waiting = new Map<number, (answer: BilibiliAnswers) => void>()

export function ask(question: BilibiliQuestion): Promise<BilibiliAnswers> {
  if (!isInHost()) {
    return import('./mock').then((m) => m.getMockAnswer(question))
  }
  const id = ++questionId
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id)
      resolve({ failed: true, error: 'Request timeout' })
    }, ANSWER_MS)
    waiting.set(id, (answer) => {
      clearTimeout(timer)
      resolve(answer)
    })
    send({ action: 'ask', id, question })
  })
}

export function receiveAnswer(id: number, answer: BilibiliAnswers): void {
  const handler = waiting.get(id)
  if (handler) {
    waiting.delete(id)
    handler(answer)
  }
}

export function sendStart(): void {
  const { audioOnly, crop, quality, liveQuality, rate, volume, muted } = useBilibili.getState()
  send({ action: 'start' })
  send({ action: 'audioOnly', on: audioOnly })
  send({ action: 'crop', on: crop })
  send({ action: 'quality', quality, isLive: false })
  send({ action: 'quality', quality: liveQuality, isLive: true })
  send({ action: 'volume', percent: muted ? 0 : volume })
  if (rate !== 1.0) send({ action: 'rate', rate })
}

export function sendSignIn(): void {
  send({ action: 'signIn' })
}

export function sendSignOut(): void {
  clearFeedCache()
  send({ action: 'signOut' })
}

export function receiveState(
  signedIn: boolean | null,
  playing: boolean | null,
  signingIn: boolean,
  name?: string | null,
  avatar?: string | null,
  mid?: string | null,
): void {
  const prevSignedIn = useBilibili.getState().signedIn
  if (prevSignedIn !== null && signedIn !== null && prevSignedIn !== signedIn) {
    clearFeedCache()
  }
  useBilibili.setState((state) => {
    const isLive = Boolean(state.playback?.isLive || state.playback?.bvid?.startsWith('live:'))
    const hasError = state.playback?.status === 'error'
    const effectivePlaying = hasError
      ? false
      : state.playback && state.playback.status
        ? isLive
          ? state.playback.status !== 'paused'
          : state.playback.status === 'playing'
        : (playing ?? state.playing)
    const nextProfile: BilibiliProfile | null =
      signedIn === false
        ? null
        : mid || name || avatar
          ? {
              mid: mid ?? state.profile?.mid ?? null,
              name: name || state.profile?.name || 'B站用户',
              avatar: avatar ?? state.profile?.avatar ?? null,
            }
          : state.profile
    return { signedIn, playing: effectivePlaying, signingIn, profile: nextProfile }
  })
}

export function isPlaybackActive(
  playing: boolean | null,
  playback: Pick<BilibiliPlayback, 'status' | 'isLive' | 'bvid'> | null | undefined,
): boolean {
  if (playback?.status === 'error' || playback?.status === 'ended') return false
  const isLive = Boolean(playback?.isLive || playback?.bvid?.startsWith('live:'))
  return Boolean(playing || playback?.status === 'playing' || (isLive && playback?.status !== 'paused'))
}

export function positionOf(playback: BilibiliState['playback'], now: number): number {
  if (!playback) return 0
  const rate = playback.rate && playback.rate > 0 ? playback.rate : 1
  const run = playback.status === 'playing' ? ((now - playback.at) / 1000) * rate : 0
  const end = playback.duration || Number.POSITIVE_INFINITY
  return Math.min(end, Math.max(0, playback.position + run))
}

export function positionNow(): number {
  const { playback } = useBilibili.getState()
  return positionOf(playback, performance.now())
}

let suppressedWatchedBvid: string | null = null

/** Prevents active playback heartbeats from resurrecting a just-cleared Continue Watching entry. */
export function setSuppressedWatchedBvid(bvid: string | null): void {
  suppressedWatchedBvid = bvid
}

function rememberWatched(): void {
  const { current, playback, watched } = useBilibili.getState()
  if (!current || !playback || current.isLive || playback.isLive || playback.status === 'error') return
  if (suppressedWatchedBvid !== null) {
    if (current.bvid === suppressedWatchedBvid) return
    suppressedWatchedBvid = null
  }
  const pos = positionNow()
  if (pos < 3) return
  const time = Math.round(pos)
  const duration = Math.round(playback.duration || current.duration || 0)
  const top = watched[0]
  if (top && top.video.bvid === current.bvid && top.time === time && top.duration === duration) return
  const entry: BilibiliWatched = {
    video: current,
    time,
    duration,
  }
  useBilibili.setState((state) => {
    const list = state.watched.filter((w) => w.video.bvid !== current.bvid)
    return { watched: [entry, ...list].slice(0, WATCHED_KEPT) }
  })
}

export function receivePlayback(playback: BilibiliPlayback | null): void {
  const now = performance.now()
  const wallAt = Date.now()
  if (playback) {
    const current = useBilibili.getState().current
    // Ignore paused/empty reports when nothing is active so stopped videos do not resurrect the mini bar.
    if (!current && (playback.status === 'paused' || !playback.bvid)) {
      return
    }

    useBilibili.setState((state) => {
      const cur = state.current
      const effectiveTitle = !isPlaceholderTitle(playback.title)
        ? playback.title
        : cur?.title && !isPlaceholderTitle(cur.title)
          ? cur.title
          : playback.title
      const effectiveAuthor = !isPlaceholderAuthor(playback.artist)
        ? playback.artist
        : cur?.author && !isPlaceholderAuthor(cur.author)
          ? cur.author
          : playback.artist
      const effectiveMid = playback.mid ?? cur?.mid
      const effectiveArtwork = playback.artwork ?? cur?.artwork
      const isLive = Boolean(playback.isLive ?? cur?.isLive ?? playback.bvid?.startsWith('live:'))
      const roomId = playback.roomId ?? cur?.roomId
      const seasonId = playback.seasonId ?? cur?.seasonId
      const epId = playback.epId ?? cur?.epId

      const incomingBvid = playback.bvid || cur?.bvid || null
      const sameVideo = Boolean(incomingBvid && state.confirmedBvid === incomingBvid)
      const preservedQualities = playback.qualities ?? (sameVideo ? state.playback?.qualities : undefined)
      const preservedEngine = playback.engine ?? (sameVideo ? state.playback?.engine : undefined)
      const isError = playback.status === 'error'
      const modeMismatch = playback.audioOnly !== undefined && playback.audioOnly !== state.audioOnly
      const cleanPlayback = {
        ...playback,
        title: effectiveTitle,
        artist: effectiveAuthor,
        mid: effectiveMid,
        artwork: effectiveArtwork,
        isLive,
        roomId,
        seasonId,
        epId,
        qualities: preservedQualities,
        engine: preservedEngine,
        audioOnly: modeMismatch ? state.audioOnly : (playback.audioOnly ?? state.audioOnly),
      }

      const updatedCurrent: BilibiliVideo = {
        bvid: playback.bvid || cur?.bvid || '',
        title: effectiveTitle,
        author: effectiveAuthor,
        mid: effectiveMid,
        artwork: effectiveArtwork,
        duration: playback.duration || cur?.duration || 0,
        isLive,
        roomId,
        seasonId,
        epId,
      }

      let queue = state.queue
      if (playback.episodes && playback.episodes.length > 0) {
        queue = {
          kind: 'episodes',
          video: updatedCurrent,
          epId: epId ?? playback.episodes[0].epId,
          seasonId,
          episodes: playback.episodes,
        }
      } else if (playback.pages && playback.pages.length > 0) {
        queue = {
          kind: 'pages',
          video: updatedCurrent,
          page: playback.page || 1,
          pages: playback.pages,
        }
      }

      const becameReady =
        !isError &&
        !modeMismatch &&
        (playback.ready === true ||
          (playback.ready === undefined && (playback.position > 0 || playback.status === 'ended')))
      const hostReady = isError ? false : modeMismatch ? state.hostReady : (sameVideo && state.hostReady) || becameReady
      const buffering = isError ? false : modeMismatch ? state.buffering : Boolean(playback.buffering)

      return {
        playback: { ...cleanPlayback, at: now, wallAt },
        playing: isError ? false : isLive ? playback.status !== 'paused' : playback.status === 'playing',
        current: updatedCurrent,
        queue,
        confirmedBvid: incomingBvid,
        hostReady,
        buffering,
      }
    })
    rememberWatched()
  } else {
    useBilibili.setState({
      playback: null,
      playing: false,
      confirmedBvid: null,
      hostReady: false,
      buffering: false,
    })
  }
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function toBilibiliMediaSource(
  playback: Pick<BilibiliPlayback, 'title' | 'artist' | 'artwork' | 'status' | 'duration' | 'position' | 'isLive'> & {
    wallAt?: number
  },
): { source: MediaSource; artwork: string | null } {
  const artwork = playback.artwork ?? null
  const isLive = Boolean(playback.isLive)
  return {
    artwork,
    source: {
      id: 'westplay-bilibili',
      service: 'bilibili',
      title: playback.title,
      artist: playback.artist,
      album: 'Bilibili',
      artwork,
      status: playback.status === 'playing' ? ('playing' as const) : ('paused' as const),
      positionMs: isLive ? 0 : Math.round(Math.max(0, playback.position) * 1000),
      positionAt: isLive ? 0 : (playback.wallAt ?? Date.now()),
      live: isLive,
      durationMs: isLive ? 0 : Math.round(Math.max(0, playback.duration) * 1000),
      controls: {
        playPause: playback.status !== 'error',
        next: !isLive,
        previous: !isLive,
        shuffle: false,
        repeat: false,
      },
      shuffle: false,
      repeat: null,
    },
  }
}

export function useBilibiliSource(): { source: MediaSource; artwork: string | null; audioOnly: boolean } | null {
  const display = useBilibili(
    useShallow((s) =>
      s.playback
        ? {
            title: s.playback.title,
            artist: s.playback.artist,
            artwork: s.playback.artwork ?? null,
            status: s.playback.status,
            duration: s.playback.duration,
            position: s.playback.position,
            wallAt: s.playback.wallAt,
            isLive: Boolean(s.playback.isLive),
            audioOnly: s.audioOnly,
          }
        : null,
    ),
  )
  return useMemo(
    () => (display ? { ...toBilibiliMediaSource(display), audioOnly: display.audioOnly } : null),
    [display],
  )
}

/** Release session data while keeping login and the player's preferences. */
export function releaseResource(): void {
  shows++
  suppressedWatchedBvid = null
  clearFeedCache()
  for (const answer of waiting.values()) answer({ failed: true })
  waiting.clear()
  const before = useBilibili.getState()
  const kept = {
    searches: before.searches,
    watched: before.watched,
    volume: before.volume,
    muted: before.muted,
    quality: before.quality,
    liveQuality: before.liveQuality,
    rate: before.rate,
    audioOnly: before.audioOnly,
    crop: before.crop,
    autoPlayNext: before.autoPlayNext,
    profile: before.profile,
  }
  useBilibili.setState({ ...useBilibili.getInitialState(), ...kept, signedIn: before.signedIn, playing: false })
}
