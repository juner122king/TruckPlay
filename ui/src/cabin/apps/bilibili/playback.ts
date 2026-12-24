import { type BilibiliMovieItem, type BilibiliVideo, isInHost } from '../../../shared/host'
import { whenTransitionEnds } from '../../state/launch'
import { ask, getShowsCount, isPlaybackActive, positionNow, positionOf, send, setSuppressedWatchedBvid } from './bridge'
import { SEARCHES_KEPT, useBilibili, WATCHED_KEPT } from './store'
import type { BilibiliTab, HomeMode, MineSection, SearchFilter, SearchOrder } from './types'

export interface PlayOptions {
  epId?: number
  startSeconds?: number
}

function resolveResumeSeconds(video: BilibiliVideo, explicitStart?: number): number {
  if (typeof explicitStart === 'number') {
    return Math.max(0, explicitStart)
  }
  const { watched } = useBilibili.getState()
  const savedWatched = watched.find((w) => w.video.bvid === video.bvid)
  const raw = video.progress ?? savedWatched?.time ?? 0
  const dur = video.duration || savedWatched?.duration || 0
  if (raw < 5) return 0
  if (dur > 0 && raw >= dur - 10) return 0
  return Math.round(raw)
}

export function playMovieItem(movie: BilibiliMovieItem, openPlayer = true): void {
  const targetEpId = movie.lastEpId ?? movie.epId
  const bvid = targetEpId ? `ep${targetEpId}` : `ss${movie.seasonId}`
  play(
    {
      bvid,
      seasonId: movie.seasonId,
      epId: targetEpId,
      title: movie.title,
      author: '哔哩哔哩影视',
      artwork: movie.cover,
      progress: movie.lastTime,
    },
    openPlayer,
    undefined,
    {
      epId: targetEpId,
      startSeconds: typeof movie.lastTime === 'number' && movie.lastTime > 0 ? movie.lastTime : undefined,
    },
  )
}

export function play(video?: BilibiliVideo, openPlayer = true, page?: number, options?: PlayOptions): void {
  const { queue } = useBilibili.getState()
  if (video) {
    setSuppressedWatchedBvid(null)
    const now = performance.now()
    const wallAt = Date.now()
    const effectiveEpId = options?.epId ?? video.epId
    const targetVideo: BilibiliVideo = effectiveEpId ? { ...video, epId: effectiveEpId } : video
    const isLive = Boolean(targetVideo.isLive || targetVideo.roomId || targetVideo.bvid?.startsWith('live:'))
    const isBangumi = Boolean(
      targetVideo.epId ||
      targetVideo.seasonId ||
      targetVideo.bvid?.startsWith('ss') ||
      targetVideo.bvid?.startsWith('ep'),
    )
    const resumeSec = isLive ? 0 : resolveResumeSeconds(targetVideo, options?.startSeconds)
    const inHost = isInHost()
    const { audioOnly, crop, quality, liveQuality, rate } = useBilibili.getState()

    send({ action: 'audioOnly', on: audioOnly })
    send({ action: 'crop', on: crop })
    send({ action: 'quality', quality: isLive ? liveQuality : quality, isLive })
    if (!isLive && rate !== 1.0) send({ action: 'rate', rate })
    if (audioOnly) send({ action: 'hide' })
    send({
      action: 'play',
      video: targetVideo,
      page,
      startSeconds: resumeSec > 0 ? resumeSec : undefined,
    })

    useBilibili.setState((state) => {
      const prevWatched = state.watched.find((w) => w.video.bvid === targetVideo.bvid)
      const nextWatched = isLive
        ? state.watched
        : [
            {
              video: targetVideo,
              time: resumeSec > 0 ? resumeSec : (prevWatched?.time ?? 0),
              duration: prevWatched?.duration ?? (targetVideo.duration || 0),
            },
            ...state.watched.filter((w) => w.video.bvid !== targetVideo.bvid),
          ].slice(0, WATCHED_KEPT)

      let nextQueue = state.queue
      if (state.queue?.kind === 'pages' && state.queue.video.bvid === targetVideo.bvid) {
        nextQueue = { ...state.queue, page: page || state.queue.page }
      } else if (
        state.queue?.kind === 'episodes' &&
        (state.queue.seasonId === targetVideo.seasonId || state.queue.episodes.some((e) => e.epId === effectiveEpId))
      ) {
        nextQueue = {
          ...state.queue,
          epId: effectiveEpId ?? state.queue.epId,
        }
      } else {
        nextQueue = null
      }

      return {
        current: targetVideo,
        open: openPlayer,
        confirmedBvid: inHost ? null : targetVideo.bvid,
        hostReady: !inHost,
        buffering: inHost,
        queue: nextQueue,
        watched: nextWatched,
        hole: audioOnly ? null : state.hole,
        playback: {
          bvid: targetVideo.bvid,
          title: targetVideo.title,
          artist: targetVideo.author,
          artwork: targetVideo.artwork,
          mid: targetVideo.mid,
          duration: isLive ? 0 : targetVideo.duration || 300,
          position: resumeSec,
          status: 'playing',
          rate: isLive ? 1.0 : rate,
          audioOnly,
          error: null,
          errorCode: null,
          at: now,
          wallAt,
          page: page || 1,
          isLive,
          roomId: targetVideo.roomId,
          seasonId: targetVideo.seasonId,
          epId: effectiveEpId,
        },
        playing: true,
        returnToPlayer: openPlayer,
      }
    })

    if (!isLive && isBangumi) {
      ask({ ask: 'bangumiDetail', seasonId: targetVideo.seasonId, epId: effectiveEpId }).then((ans) => {
        if (ans.episodes && ans.episodes.length > 0) {
          const cur = useBilibili.getState().current
          if (
            cur &&
            (cur.seasonId === targetVideo.seasonId || cur.epId === effectiveEpId || cur.bvid === targetVideo.bvid)
          ) {
            useBilibili.setState({
              queue: {
                kind: 'episodes',
                video: cur,
                epId: effectiveEpId ?? ans.episodes[0].epId,
                seasonId: targetVideo.seasonId,
                episodes: ans.episodes,
              },
            })
          }
        }
      })
    } else if (!isLive) {
      ask({ ask: 'related', bvid: targetVideo.bvid }).then((ans) => {
        if (ans.videos) useBilibili.setState({ related: ans.videos })
      })
      ask({ ask: 'playlist', bvid: targetVideo.bvid }).then((ans) => {
        if (ans.pages && ans.pages.length > 0 && useBilibili.getState().current?.bvid === targetVideo.bvid) {
          useBilibili.setState({
            queue: {
              kind: 'pages',
              video: targetVideo,
              page: page || 1,
              pages: ans.pages,
            },
          })
        }
      })
    }
  } else if (page !== undefined && queue?.kind === 'pages') {
    const inHost = isInHost()
    send({ action: 'play', video: queue.video, page, startSeconds: 0 })
    useBilibili.setState({
      queue: { ...queue, page },
      open: openPlayer,
      hostReady: !inHost,
      buffering: inHost,
    })
  } else if (options?.epId !== undefined && queue?.kind === 'episodes') {
    const ep = queue.episodes.find((e) => e.epId === options.epId)
    if (ep) {
      const epVideo: BilibiliVideo = {
        ...queue.video,
        bvid: `ep${ep.epId}`,
        epId: ep.epId,
        seasonId: queue.seasonId ?? queue.video.seasonId,
        cid: ep.cid,
        title: ep.longTitle ? `${ep.title} ${ep.longTitle}` : ep.title,
        artwork: ep.cover ?? queue.video.artwork,
        duration: ep.duration,
      }
      play(epVideo, openPlayer, undefined, { epId: ep.epId, startSeconds: 0 })
    }
  } else {
    send({ action: 'play' })
    const { playback } = useBilibili.getState()
    if (playback) {
      useBilibili.setState({
        playback: { ...playback, status: 'playing', at: performance.now(), wallAt: Date.now() },
        playing: true,
      })
    }
  }
}

export function replay(): void {
  const { current, queue } = useBilibili.getState()
  if (queue?.kind === 'pages') {
    play(queue.video, true, queue.page, { startSeconds: 0 })
  } else if (queue?.kind === 'episodes') {
    play(undefined, true, undefined, { epId: queue.epId, startSeconds: 0 })
  } else if (current) {
    play(current, true, undefined, { startSeconds: 0 })
  } else {
    send({ action: 'seek', seconds: 0 })
    send({ action: 'play' })
    useBilibili.setState((state) => ({
      playback: state.playback
        ? { ...state.playback, position: 0, status: 'playing', at: performance.now(), wallAt: Date.now() }
        : null,
      playing: true,
    }))
  }
}

export function retryCurrentPlayback(): void {
  const { current, playback, queue } = useBilibili.getState()
  if (!current) return
  const pos = playback && playback.position > 3 ? Math.round(playback.position) : 0
  if (queue?.kind === 'pages') {
    play(queue.video, true, queue.page, { startSeconds: pos })
  } else if (queue?.kind === 'episodes') {
    play(current, true, undefined, { epId: queue.epId, startSeconds: pos })
  } else {
    play(current, true, undefined, { startSeconds: current.isLive ? 0 : pos })
  }
}

export function pausePlayback(): void {
  const { playing, buffering, playback } = useBilibili.getState()
  if (!isPlaybackActive(playing, playback) && !buffering) return
  send({ action: 'pause' })
  if (playback) {
    const now = performance.now()
    useBilibili.setState({
      playback: { ...playback, position: positionOf(playback, now), status: 'paused', at: now, wallAt: Date.now() },
      playing: false,
      buffering: false,
    })
  } else {
    useBilibili.setState({ playing: false, buffering: false })
  }
}

export function resumePlayback(): void {
  const { playing, playback } = useBilibili.getState()
  if (playing || playback?.status === 'ended' || playback?.status === 'error') return
  send({ action: 'play' })
  if (playback) {
    useBilibili.setState({
      playback: { ...playback, status: 'playing', at: performance.now(), wallAt: Date.now() },
      playing: true,
    })
  } else {
    useBilibili.setState({ playing: true })
  }
}

export function playOrPause(): void {
  const { playing, playback } = useBilibili.getState()
  if (playback?.status === 'ended') {
    replay()
    return
  }
  if (playback?.status === 'error') {
    retryCurrentPlayback()
    return
  }
  if (isPlaybackActive(playing, playback)) pausePlayback()
  else resumePlayback()
}

export function seek(seconds: number): void {
  const safe = Math.max(0, seconds)
  send({ action: 'seek', seconds: safe })
  const { playback } = useBilibili.getState()
  if (playback) {
    useBilibili.setState({
      playback: {
        ...playback,
        position: safe,
        status: playback.status === 'ended' ? 'playing' : playback.status,
        at: performance.now(),
        wallAt: Date.now(),
      },
    })
  }
}

export function seekBy(seconds: number): void {
  const now = positionNow()
  const { playback } = useBilibili.getState()
  const duration = playback?.duration || 1000000
  seek(Math.min(duration, Math.max(0, now + seconds)))
}

export type NextPlayableItem =
  | { kind: 'page'; label: string; page: number }
  | { kind: 'episode'; label: string; epId: number }
  | { kind: 'related'; label: string; video: BilibiliVideo }

export function getNextPlayableItem(): NextPlayableItem | null {
  const { current, playback, queue, related } = useBilibili.getState()
  const isLive = Boolean(current?.isLive || playback?.isLive || playback?.bvid?.startsWith('live:'))
  if (isLive) return null

  if (queue?.kind === 'pages' && queue.page < queue.pages.length) {
    const nextP = queue.pages.find((p) => p.page === queue.page + 1)
    if (nextP) {
      return { kind: 'page', label: `P${nextP.page} ${nextP.part}`, page: nextP.page }
    }
  }
  if (queue?.kind === 'episodes') {
    const idx = queue.episodes.findIndex((e) => e.epId === queue.epId)
    if (idx >= 0 && idx + 1 < queue.episodes.length) {
      const nextEp = queue.episodes[idx + 1]
      if (!nextEp.isPreview) {
        return {
          kind: 'episode',
          label: nextEp.longTitle ? `${nextEp.title} ${nextEp.longTitle}` : nextEp.title,
          epId: nextEp.epId,
        }
      }
    }
  }
  const currentBvid = current?.bvid || playback?.bvid || ''
  if (related && related.length > 0) {
    const nextVideo = related.find((v) => v.bvid && v.bvid !== currentBvid) ?? related[0]
    if (nextVideo) {
      return { kind: 'related', label: nextVideo.title, video: nextVideo }
    }
  }
  return null
}

export function skip(direction: 1 | -1): boolean {
  const { current, playback, open, queue, related, watched } = useBilibili.getState()
  if (!current && !playback) return false
  const isLive = Boolean(current?.isLive || playback?.isLive || playback?.bvid?.startsWith('live:'))
  if (isLive) return false

  if (queue?.kind === 'pages' && queue.pages.length > 1) {
    const nextPage = queue.page + direction
    if (nextPage >= 1 && nextPage <= queue.pages.length) {
      play(queue.video, open, nextPage, { startSeconds: 0 })
      return true
    }
  }
  if (queue?.kind === 'episodes' && queue.episodes.length > 1) {
    const idx = queue.episodes.findIndex((e) => e.epId === queue.epId)
    const target = idx >= 0 ? queue.episodes[idx + direction] : undefined
    if (target && !target.isPreview) {
      play(undefined, open, undefined, { epId: target.epId, startSeconds: 0 })
      return true
    }
  }

  const currentBvid = current?.bvid || playback?.bvid || ''
  if (direction === 1 && related && related.length > 0) {
    const nextVideo = related.find((v) => v.bvid && v.bvid !== currentBvid) ?? related[0]
    if (nextVideo) {
      play(nextVideo, open)
      return true
    }
  }
  if (direction === -1) {
    const prevVideo = watched.find((w) => w.video.bvid && w.video.bvid !== currentBvid && !w.video.isLive)?.video
    if (prevVideo) {
      if (positionNow() > 5) seek(0)
      else play(prevVideo, open)
      return true
    }
  }
  seekBy(direction * 10)
  return true
}

export function setQuality(quality: number, isLive = false): void {
  useBilibili.setState((state) => ({
    ...(isLive ? { liveQuality: quality } : { quality }),
    playback: state.playback ? { ...state.playback, quality } : state.playback,
  }))
  send({ action: 'quality', quality, isLive })
}

export function setRate(rate: number): void {
  const now = performance.now()
  useBilibili.setState((state) => ({
    rate,
    playback: state.playback
      ? { ...state.playback, position: positionOf(state.playback, now), rate, at: now, wallAt: Date.now() }
      : state.playback,
  }))
  send({ action: 'rate', rate })
}

/** Transient rate override for long-press 2x gesture; does not overwrite saved user rate preference. */
export function setTransientRate(rate: number): void {
  const now = performance.now()
  useBilibili.setState((state) => ({
    playback: state.playback
      ? { ...state.playback, position: positionOf(state.playback, now), rate, at: now, wallAt: Date.now() }
      : state.playback,
  }))
  send({ action: 'rate', rate })
}

export function setAudioOnly(on: boolean): void {
  const inHost = isInHost()
  useBilibili.setState((state) => {
    const switchingToVideo = state.audioOnly && !on && Boolean(state.current || state.playback)
    return {
      audioOnly: on,
      hole: on ? null : state.hole,
      hostReady: switchingToVideo && inHost ? false : state.hostReady,
      buffering: switchingToVideo && inHost ? true : state.buffering,
      playback: state.playback ? { ...state.playback, audioOnly: on } : state.playback,
    }
  })
  if (on) send({ action: 'hide' })
  send({ action: 'audioOnly', on })
}

export function toggleAudioOnly(): void {
  const { audioOnly } = useBilibili.getState()
  setAudioOnly(!audioOnly)
}

export function setCrop(on: boolean): void {
  useBilibili.setState({ crop: on })
  send({ action: 'crop', on })
}

export function toggleCrop(): void {
  const { crop } = useBilibili.getState()
  setCrop(!crop)
}

export function setAutoPlayNext(on: boolean): void {
  useBilibili.setState({ autoPlayNext: on })
}

/** Transient volume change used by automatic game pause/resume fade; never overwrites saved user volume. */
export function applyFadeVolume(share: number): void {
  const clamped = Number.isFinite(share) ? Math.max(0, Math.min(1, share)) : 1
  send({ action: 'volume', percent: Math.round(clamped * 100) })
}

export function sendVolume(percent: number): void {
  const safe = Math.max(0, Math.min(100, Math.round(percent)))
  useBilibili.setState({ volume: safe, muted: false })
  send({ action: 'volume', percent: safe })
}

export function toggleMute(): void {
  const { volume, muted } = useBilibili.getState()
  if (muted) {
    useBilibili.setState({ muted: false })
    send({ action: 'volume', percent: volume })
  } else {
    useBilibili.setState({ muted: true })
    send({ action: 'volume', percent: 0 })
  }
}

export function openPlayer(returnTo = false): void {
  useBilibili.setState({ open: true, returnToPlayer: returnTo })
}

export function reopenPlayer(): void {
  if (useBilibili.getState().current || useBilibili.getState().playback) {
    useBilibili.setState({ open: true, returnToPlayer: false })
  }
}

export function closePlayer(): void {
  useBilibili.setState({ open: false, returnToPlayer: false })
  const placed = getShowsCount()
  whenTransitionEnds(() => {
    if (getShowsCount() === placed && !useBilibili.getState().open && !useBilibili.getState().hole) {
      send({ action: 'hide' })
    }
  })
}

export function leavePlayer(): void {
  useBilibili.setState({ open: false, returnToPlayer: useBilibili.getState().current !== null })
  const placed = getShowsCount()
  whenTransitionEnds(() => {
    if (getShowsCount() === placed && !useBilibili.getState().open && !useBilibili.getState().hole) {
      send({ action: 'hide' })
    }
  })
}

export function stopVideo(): void {
  setSuppressedWatchedBvid(null)
  send({ action: 'stop' })
  send({ action: 'hide' })
  useBilibili.setState({
    playback: null,
    current: null,
    confirmedBvid: null,
    hostReady: false,
    buffering: false,
    open: false,
    returnToPlayer: false,
    playing: false,
    queue: null,
    related: null,
  })
}

export function selectTab(tab: BilibiliTab): void {
  useBilibili.setState({ tab })
}

export function setHomeMode(homeMode: HomeMode): void {
  useBilibili.setState({ homeMode })
}

export function setMineSection(mineSection: MineSection): void {
  useBilibili.setState({ mineSection })
}

export function openResults(query: string, filter: SearchFilter = 'videos', order: SearchOrder = 'totalrank'): void {
  useBilibili.setState((state) => {
    const top = state.views.at(-1)
    const nextView = { id: `results-${Date.now()}`, kind: 'results' as const, query, filter, order }
    if (top?.kind === 'results' && top.query === query) {
      return { views: [...state.views.slice(0, -1), { ...nextView, id: top.id }] }
    }
    return { views: [...state.views, nextView] }
  })
}

export function openChannel(channel: { mid: string; name: string; avatar?: string | null }): void {
  if (!channel || !channel.mid || channel.mid === 'undefined') return
  useBilibili.setState((state) => ({
    views: [...state.views, { id: `channel-${channel.mid}-${Date.now()}`, kind: 'channel', channel }],
  }))
}

export function goBack(): void {
  useBilibili.setState((state) => ({
    views: state.views.slice(0, -1),
  }))
}

export function clearViews(): void {
  useBilibili.setState({ views: [] })
}

export function rememberSearch(query: string): void {
  const trimmed = query.trim()
  if (!trimmed) return
  useBilibili.setState((state) => {
    const list = state.searches.filter((s) => s.toLowerCase() !== trimmed.toLowerCase())
    return { searches: [trimmed, ...list].slice(0, SEARCHES_KEPT) }
  })
}

export function forgetSearch(query: string): void {
  useBilibili.setState((state) => ({
    searches: state.searches.filter((s) => s !== query),
  }))
}

export function clearSearches(): void {
  useBilibili.setState({ searches: [] })
}

export function clearWatched(): void {
  const { current, playback } = useBilibili.getState()
  setSuppressedWatchedBvid(current?.bvid || playback?.bvid || null)
  useBilibili.setState({ watched: [] })
}

export async function loadHotSearches(): Promise<void> {
  if (useBilibili.getState().hotSearches.length > 0) return
  const ans = await ask({ ask: 'hotSearch' })
  if (ans.hotSearches && ans.hotSearches.length > 0) {
    useBilibili.setState({ hotSearches: ans.hotSearches })
  }
}
