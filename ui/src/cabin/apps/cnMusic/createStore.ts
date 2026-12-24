import { useEffect, useMemo } from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { isInHost, type Lyrics, postToHost } from '../../../shared/host'
import type { MediaSource } from '../../../shared/media'

export interface CnMusicCategory {
  id: string
  name: string
  kind: 'brand' | 'genre'
}

export type CollectionKind = 'playlist' | 'radio' | 'artist'
export type CnMusicPlayMode = 'loop' | 'shuffle' | 'single'

export interface UserProfile {
  nickname: string
  avatarUrl?: string
  vipType?: number
}

export interface PlaybackNotice {
  trackId: string
  title: string
  reason: 'login_required' | 'vip_required' | 'unavailable'
  skippedTo?: string
}

export interface CnMusicTrack {
  id: string
  songId?: string
  mediaMid?: string
  title: string
  artist: string
  album?: string
  artwork?: string
  duration?: number
  url?: string
  fee?: number
  payPlay?: number
  playable?: boolean
}

export interface CnMusicPlaylist {
  id: string
  name: string
  coverImgUrl?: string
  trackCount: number
  playCount?: number
  subscribed?: boolean
}

export interface CnMusicRadio {
  id: string
  name: string
  picUrl?: string
  djName?: string
  programCount: number
  subCount?: number
}

export interface CnMusicArtist {
  id: string
  name: string
  picUrl?: string
  albumSize?: number
  musicSize?: number
}

export interface CnMusicPlayback {
  title: string
  artist: string
  artwork?: string
  duration: number
  position: number
  status: string
  trackId?: string
  error?: string
}

export interface CnMusicState<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  signedIn: boolean | null
  signingIn: boolean
  playing: boolean | null
  tracks: TTrack[]
  playlists: CnMusicPlaylist[]
  radios: CnMusicRadio[]
  artists: CnMusicArtist[]
  recommendedPlaylists: CnMusicPlaylist[]
  currentPlaylist: CnMusicPlaylist | null
  currentCollectionKind: CollectionKind
  currentCollectionSubtitle?: string
  tab: TTab
  myCategory: TMyCategory
  discoverChartId: string
  searchQuery: string
  loading: boolean
  playback: (CnMusicPlayback & { at: number }) | null
  playbackNotice: PlaybackNotice | null
  nowPlaying: boolean
  direction: 1 | -1
  volume: number
  lyrics: Lyrics | null
  lyricsTrackId: string | null
  lyricsLoading: boolean
  playMode: CnMusicPlayMode
  queue: TTrack[]
  queueIndex: number
  queueOpen: boolean
  likedTrackIds: string[]
  userProfile: UserProfile | null
}

export interface CnMusicMockFixtures<TTrack extends CnMusicTrack> {
  tracks: TTrack[]
  userPlaylists: CnMusicPlaylist[]
  userRadios: CnMusicRadio[]
  userArtists: CnMusicArtist[]
  recommendedPlaylists: CnMusicPlaylist[]
  previewProfile: UserProfile
  previewLyricsLrc?: string
  previewTrackIndex: number
  previewLikedIds: string[]
  getFallbackTracksForPlaylist(playlist: CnMusicPlaylist): TTrack[]
  getFallbackTracksForRadio(radio: CnMusicRadio): TTrack[]
  getFallbackTracksForArtist(artist: CnMusicArtist): TTrack[]
  getSpecialChartTracks?(chartId: string): TTrack[] | null
}

export interface CnMusicStoreConfig<TTrack extends CnMusicTrack> {
  service: 'netease' | 'qqmusic'
  albumName: string
  defaultUserNickname: string
  defaultDiscoverChartId: string
  defaultDuration: number
  vipTierName: string
  supportsLyrics: boolean
  supportsLoginRequired: boolean
  /** NetEase exposes radios inside the `my` tab (`userRadios`); QQ Music exposes a top-level `radio` tab (`radios`). */
  radioMode: 'myCategory' | 'topTab'
  radioQuestion: 'radioPrograms' | 'radioSongs'
  roamingChartId?: string
  fallbackEmptyUserPlaylists: boolean
  userPlaylistsTimeoutMs: number
  isSyntheticPlaylist(id: string): boolean
  isVipTrack(track: TTrack): boolean
  markTrackVipFlag(track: TTrack): TTrack
  radioSubtitle(radio: CnMusicRadio): string
  artistDefaultSubtitle: string
  loadMock(): Promise<CnMusicMockFixtures<TTrack>>
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

/** Parses standard LRC lyric text into the shared `Lyrics` structure used by `LyricsLines`. */
export function parseLrc(raw?: string | null): Lyrics {
  if (!raw || !raw.trim()) return { synced: false, lines: [] }
  const timestampRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g
  const metaRe = /^\[(ti|ar|al|by|offset|re|ve):/i
  const timed: { start: number; text: string }[] = []
  const plain: string[] = []

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || metaRe.test(trimmed)) continue
    timestampRe.lastIndex = 0
    const starts: number[] = []
    let match: RegExpExecArray | null
    while ((match = timestampRe.exec(trimmed)) !== null) {
      const minutes = Number(match[1])
      const seconds = Number(match[2])
      const fracRaw = match[3] || '0'
      const frac = fracRaw.length === 3 ? Number(fracRaw) / 1000 : Number(fracRaw.padEnd(2, '0')) / 100
      starts.push(minutes * 60 + seconds + frac)
    }
    const text = decodeHtmlEntities(trimmed.replace(timestampRe, '').trim())
    if (!text) continue
    if (starts.length > 0) {
      for (const start of starts) timed.push({ start, text })
    } else {
      plain.push(text)
    }
  }

  if (timed.length > 0) {
    timed.sort((a, b) => a.start - b.start)
    const lines = timed.map((item, idx) => {
      const next = timed[idx + 1]
      const prev = timed[idx - 1]
      const stanza = prev !== undefined && item.start - prev.start >= 10
      return {
        start: item.start,
        end: next ? next.start : 0,
        text: item.text,
        ...(stanza ? { stanza: true } : {}),
      }
    })
    return { synced: true, lines }
  }

  return {
    synced: false,
    lines: plain.map((text) => ({ start: 0, end: 0, text })),
  }
}

export function positionOf(playback: (CnMusicPlayback & { at: number }) | null, now: number): number {
  if (!playback) return 0
  const run = playback.status === 'playing' ? (now - playback.at) / 1000 : 0
  const end = playback.duration || Number.POSITIVE_INFINITY
  return Math.min(end, playback.position + run)
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

function resolveCurrentQueueIndex<TTrack extends CnMusicTrack>(
  queue: TTrack[],
  queueIndex: number,
  trackId?: string,
): number {
  if (queue.length === 0) return -1
  if (trackId) {
    if (queueIndex >= 0 && queueIndex < queue.length && queue[queueIndex]?.id === trackId) {
      return queueIndex
    }
    const found = queue.findIndex((t) => t.id === trackId)
    if (found >= 0) return found
  }
  return queueIndex >= 0 && queueIndex < queue.length ? queueIndex : 0
}

type AskKind =
  | 'recommend'
  | 'chart'
  | 'roaming'
  | 'radios'
  | 'userPlaylists'
  | 'userRadios'
  | 'userArtists'
  | 'search'
  | 'playlistTracks'
  | 'radioCollection'
  | 'artistSongs'
  | 'lyrics'

interface InFlightAsk {
  kind: AskKind
  playlistId?: string
  trackId?: string
}

export interface CnMusicStoreHandle<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  useStore: UseBoundStore<StoreApi<CnMusicState<TTrack, TTab, TMyCategory>>>
  hydratePreview(): Promise<void>
  sendStart(): void
  sendSignIn(): void
  sendSignOut(): void
  selectTab(tab: TTab): void
  selectMyCategory(category: TMyCategory): void
  selectDiscoverChart(chartId: string): void
  searchSongs(query: string): void
  selectPlaylist(playlist: CnMusicPlaylist): void
  selectRadio(radio: CnMusicRadio): void
  selectArtist(artist: CnMusicArtist): void
  backToPlaylists(): void
  togglePlayMode(): void
  toggleLike(trackId: string): void
  toggleQueue(open?: boolean): void
  toggleFullscreenPlayer(open?: boolean): void
  clearQueue(): void
  removeFromQueue(index: number): void
  playQueueTrack(index: number): void
  isPlaybackPending(): boolean
  formatPlaybackNotice(notice: PlaybackNotice): string
  dismissPlaybackNotice(): void
  receiveState(
    signedIn: boolean | null,
    playing: boolean | null,
    signingIn: boolean,
    nickname?: string | null,
    avatarUrl?: string | null,
    vipType?: number | null,
  ): void
  receiveAnswer(
    id: number,
    failed?: boolean,
    error?: string,
    songs?: TTrack[] | null,
    playlists?: CnMusicPlaylist[] | null,
    lyric?: string | null,
    radios?: CnMusicRadio[] | null,
    artists?: CnMusicArtist[] | null,
  ): void
  advanceOnTrackEnd(endedTrackId?: string): void
  receivePlayback(playback: CnMusicPlayback | null): void
  positionOf(playback: (CnMusicPlayback & { at: number }) | null, now: number): number
  play(track?: TTrack, list?: TTrack[], index?: number): void
  playShuffled(list: TTrack[]): void
  playOrPause(): void
  skip(direction: 1 | -1): boolean
  seek(seconds: number): void
  sendVolume(percent: number): void
  setVolume(percent: number): void
  setNowPlaying(open: boolean): void
  requestLyrics(trackId: string, songId?: string): void
  usePreviewPlaybackEnd(): void
  useMediaSource(): { source: MediaSource; artwork: string | null } | null
  releaseResource(): void
}

/**
 * Shared state/playback/queue/ask store factory for domestic music streaming services (NetEase Cloud Music
 * & QQ Music). Preserves exact per-service wire protocol, VIP auto-skip, LRC lyrics, and lazy browser mocks.
 */
export function createCnMusicStore<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>(
  config: CnMusicStoreConfig<TTrack>,
): CnMusicStoreHandle<TTrack, TTab, TMyCategory> {
  const IN_HOST = typeof window !== 'undefined' && isInHost()

  let cachedMock: CnMusicMockFixtures<TTrack> | null = null
  let mockPromise: Promise<CnMusicMockFixtures<TTrack>> | null = null

  function loadMock(): Promise<CnMusicMockFixtures<TTrack>> {
    if (cachedMock) return Promise.resolve(cachedMock)
    if (!mockPromise) {
      mockPromise = config.loadMock().then((m) => {
        cachedMock = m
        return m
      })
    }
    return mockPromise
  }

  function withMock(fn: (mock: CnMusicMockFixtures<TTrack>) => void): void {
    if (cachedMock) fn(cachedMock)
    else void loadMock().then(fn)
  }

  const useStore = create<CnMusicState<TTrack, TTab, TMyCategory>>(() => ({
    signedIn: IN_HOST ? null : true,
    signingIn: false,
    playing: false,
    tracks: [],
    playlists: [],
    radios: [],
    artists: [],
    recommendedPlaylists: [],
    currentPlaylist: null,
    currentCollectionKind: 'playlist',
    currentCollectionSubtitle: undefined,
    tab: 'recommend' as TTab,
    myCategory: 'all' as TMyCategory,
    discoverChartId: config.defaultDiscoverChartId,
    searchQuery: '',
    loading: false,
    playback: null,
    playbackNotice: null,
    nowPlaying: false,
    direction: 1,
    volume: 1,
    lyrics: null,
    lyricsTrackId: null,
    lyricsLoading: false,
    playMode: 'loop',
    queue: [],
    queueIndex: 0,
    queueOpen: false,
    likedTrackIds: [],
    userProfile: null,
  }))

  let nextAskId = 100
  const inFlightAsks = new Map<number, InFlightAsk>()
  let latestRecommendAskId = 0
  let latestUserPlaylistsAskId = 0
  let latestRadiosAskId = 0
  let latestUserArtistsAskId = 0
  let latestTabTracksAskId = 0
  let latestPlaylistTracksAskId = 0
  let latestLyricsAskId = 0
  let savedTabTracks: TTrack[] | null = null

  let playbackStartedInHost = false
  let playbackPendingTrackId: string | null = null
  let playbackWanted = false
  let playSessionSeq = 0
  let lastEndedSessionKey: string | null = null
  let lastEndedTrackId: string | null = null
  let ignoreDuplicateEndTrackId: string | null = null
  let vipBlockedForSession = false
  const autoSkipVisitedIds = new Set<string>()
  let noticeTimer: ReturnType<typeof setTimeout> | null = null

  function send(command: Record<string, unknown>): void {
    if (!isInHost()) return
    if (config.service === 'netease') {
      postToHost({ type: 'netease', command: command as never })
    } else {
      postToHost({ type: 'qqmusic', command: command as never })
    }
  }

  function sendAsk(
    question: Record<string, unknown>,
    kind: AskKind,
    meta?: { playlistId?: string; trackId?: string },
  ): number {
    const id = nextAskId++
    inFlightAsks.set(id, { kind, ...meta })
    if (kind === 'recommend') latestRecommendAskId = id
    if (kind === 'userPlaylists') latestUserPlaylistsAskId = id
    if (kind === 'radios' || kind === 'userRadios') latestRadiosAskId = id
    if (kind === 'userArtists') latestUserArtistsAskId = id
    if (kind === 'lyrics') latestLyricsAskId = id
    if (kind === 'playlistTracks' || kind === 'radioCollection' || kind === 'artistSongs') {
      latestPlaylistTracksAskId = id
    } else if (kind === 'recommend' || kind === 'chart' || kind === 'roaming' || kind === 'search') {
      latestTabTracksAskId = id
    }
    send({ action: 'ask', id, question })
    return id
  }

  async function hydratePreview(): Promise<void> {
    if (isInHost()) return
    const m = await loadMock()
    const seed = m.tracks[m.previewTrackIndex] ?? m.tracks[0]
    useStore.setState((s) => ({
      tracks: s.tracks.length > 0 ? s.tracks : m.tracks,
      playlists: s.playlists.length > 0 ? s.playlists : m.userPlaylists,
      radios: s.radios.length > 0 ? s.radios : m.userRadios,
      artists: s.artists.length > 0 ? s.artists : m.userArtists,
      recommendedPlaylists: s.recommendedPlaylists.length > 0 ? s.recommendedPlaylists : m.recommendedPlaylists,
      playback:
        s.playback ??
        (seed
          ? {
              title: seed.title,
              artist: seed.artist,
              artwork: seed.artwork,
              duration: seed.duration ?? config.defaultDuration,
              position: 28,
              status: 'paused',
              trackId: seed.id,
              at: performance.now(),
            }
          : null),
      ...(m.previewLyricsLrc
        ? {
            lyrics: s.lyrics ?? parseLrc(m.previewLyricsLrc),
            lyricsTrackId: s.lyricsTrackId ?? seed?.id ?? null,
          }
        : {}),
      queue: s.queue.length > 0 ? s.queue : m.tracks,
      queueIndex: s.queue.length > 0 ? s.queueIndex : m.previewTrackIndex,
      likedTrackIds: s.likedTrackIds.length > 0 ? s.likedTrackIds : m.previewLikedIds,
      userProfile: s.userProfile ?? m.previewProfile,
    }))
  }

  if (typeof window !== 'undefined' && !IN_HOST) {
    void hydratePreview()
  }

  function isTrackVipLocked(track: TTrack, assumeNoVip: boolean): boolean {
    if (track.playable === false) return true
    if (assumeNoVip && config.isVipTrack(track)) return true
    return false
  }

  function markTrackUnplayable(trackId: string, reason: 'vip_required' | 'unavailable'): void {
    const patch = (t: TTrack): TTrack => {
      if (t.id !== trackId) return t
      const base = { ...t, playable: false }
      return reason === 'vip_required' ? config.markTrackVipFlag(base) : base
    }
    useStore.setState((s) => ({
      tracks: s.tracks.map(patch),
      queue: s.queue.map(patch),
    }))
  }

  function findNextPlayableIndex(
    queue: TTrack[],
    fromIndex: number,
    direction: 1 | -1,
    playMode: CnMusicPlayMode,
    visited: Set<string>,
    assumeNoVip: boolean,
  ): number {
    if (queue.length === 0) return -1
    const safeFrom = fromIndex >= 0 && fromIndex < queue.length ? fromIndex : 0
    const candidates: number[] = []
    for (let offset = 1; offset < queue.length; offset++) {
      const idx = (safeFrom + direction * offset + queue.length * 2) % queue.length
      candidates.push(idx)
    }
    if (playMode === 'shuffle') {
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[candidates[i], candidates[j]] = [candidates[j], candidates[i]]
      }
    }
    for (const idx of candidates) {
      const candidate = queue[idx]
      if (!candidate || visited.has(candidate.id)) continue
      if (!isTrackVipLocked(candidate, assumeNoVip)) return idx
    }
    return -1
  }

  function requestLyrics(trackId: string, songId?: string): void {
    if (!config.supportsLyrics || !trackId) return
    if (!isInHost()) {
      withMock((m) =>
        useStore.setState({
          lyrics: parseLrc(m.previewLyricsLrc),
          lyricsTrackId: trackId,
          lyricsLoading: false,
        }),
      )
      return
    }
    useStore.setState({ lyrics: null, lyricsTrackId: trackId, lyricsLoading: true })
    const askId = sendAsk({ ask: 'lyrics', id: trackId, ...(songId ? { songId } : {}) }, 'lyrics', { trackId })
    setTimeout(() => {
      const s = useStore.getState()
      if (inFlightAsks.has(askId) && askId === latestLyricsAskId && s.lyricsLoading) {
        inFlightAsks.delete(askId)
        useStore.setState({ lyricsLoading: false })
      }
    }, 6000)
  }

  function sendStart(): void {
    send({ action: 'start' })
    sendAsk({ ask: 'recommend' }, 'recommend')
  }

  function sendSignIn(): void {
    send({ action: 'signIn' })
  }

  function sendSignOut(): void {
    playbackWanted = false
    playbackPendingTrackId = null
    lastEndedTrackId = null
    ignoreDuplicateEndTrackId = null
    useStore.setState({ userProfile: null, playing: false })
    send({ action: 'signOut' })
  }

  function fetchMyCategoryData(category: TMyCategory): void {
    if (config.radioMode === 'myCategory' && category === 'radio') {
      const currentRadios = useStore.getState().radios
      if (!currentRadios || currentRadios.length === 0) {
        if (isInHost()) {
          useStore.setState({ radios: [] })
        } else {
          withMock((m) => useStore.setState((s) => ({ radios: s.radios.length > 0 ? s.radios : m.userRadios })))
        }
      }
      useStore.setState({ loading: isInHost() })
      if (!isInHost()) return
      const askId = sendAsk({ ask: 'userRadios' }, 'userRadios')
      setTimeout(() => {
        const s = useStore.getState()
        if (inFlightAsks.has(askId) && s.loading && s.tab === 'my' && askId === latestRadiosAskId) {
          inFlightAsks.delete(askId)
          useStore.setState({ loading: false })
        }
      }, 3000)
      return
    }

    if (category === 'artist') {
      const currentArtists = useStore.getState().artists
      if (!currentArtists || currentArtists.length === 0) {
        if (isInHost()) {
          useStore.setState({ artists: [] })
        } else {
          withMock((m) => useStore.setState((s) => ({ artists: s.artists.length > 0 ? s.artists : m.userArtists })))
        }
      }
      useStore.setState({ loading: isInHost() })
      if (!isInHost()) return
      const askId = sendAsk({ ask: 'userArtists' }, 'userArtists')
      setTimeout(() => {
        const s = useStore.getState()
        if (inFlightAsks.has(askId) && s.loading && s.tab === 'my' && askId === latestUserArtistsAskId) {
          inFlightAsks.delete(askId)
          useStore.setState({ loading: false })
        }
      }, 3000)
      return
    }

    const current = useStore.getState().playlists
    if (!current || current.length === 0) {
      if (isInHost()) {
        if (!config.fallbackEmptyUserPlaylists) useStore.setState({ playlists: [] })
      } else {
        withMock((m) =>
          useStore.setState((s) => ({ playlists: s.playlists.length > 0 ? s.playlists : m.userPlaylists })),
        )
      }
    }
    useStore.setState({ loading: isInHost() })
    if (!isInHost()) return
    const askId = sendAsk({ ask: 'userPlaylists' }, 'userPlaylists')
    setTimeout(() => {
      const s = useStore.getState()
      if (inFlightAsks.has(askId) && s.loading && s.tab === 'my' && askId === latestUserPlaylistsAskId) {
        inFlightAsks.delete(askId)
        useStore.setState({ loading: false })
      }
    }, config.userPlaylistsTimeoutMs)
  }

  function loadDiscoverChart(chartId: string): void {
    const seq = nextAskId++
    if (cachedMock?.getSpecialChartTracks) {
      const special = cachedMock.getSpecialChartTracks(chartId)
      if (special) {
        latestTabTracksAskId = seq
        useStore.setState({ tracks: special, loading: false })
        return
      }
    }
    if (config.service === 'netease' && (chartId === 'rock' || chartId === 'folk')) {
      latestTabTracksAskId = seq
      useStore.setState({ loading: false })
      withMock((m) => {
        const special = m.getSpecialChartTracks?.(chartId)
        if (special && latestTabTracksAskId === seq) {
          useStore.setState({ tracks: special, loading: false })
        }
      })
      return
    }
    useStore.setState({ loading: isInHost() })
    sendAsk({ ask: 'chart', id: chartId }, 'chart')
  }

  function selectTab(tab: TTab): void {
    latestPlaylistTracksAskId = nextAskId++
    const restoreTracks = savedTabTracks
    savedTabTracks = null
    useStore.setState({
      tab,
      currentPlaylist: null,
      currentCollectionKind: 'playlist',
      currentCollectionSubtitle: undefined,
      ...(restoreTracks && restoreTracks.length > 0 ? { tracks: restoreTracks } : {}),
    })
    if (tab === 'recommend') {
      useStore.setState({ loading: isInHost() })
      sendAsk({ ask: 'recommend' }, 'recommend')
    } else if (tab === 'discover') {
      loadDiscoverChart(useStore.getState().discoverChartId)
    } else if (tab === 'roaming' && config.roamingChartId) {
      useStore.setState({ loading: isInHost() })
      sendAsk({ ask: 'chart', id: config.roamingChartId }, 'roaming')
    } else if (tab === 'radio' && config.radioMode === 'topTab') {
      const currentRadios = useStore.getState().radios
      if (!currentRadios || currentRadios.length === 0) {
        if (isInHost()) {
          useStore.setState({ radios: [] })
        } else {
          withMock((m) => useStore.setState((s) => ({ radios: s.radios.length > 0 ? s.radios : m.userRadios })))
        }
      }
      useStore.setState({ loading: isInHost() })
      if (!isInHost()) return
      const askId = sendAsk({ ask: 'radios' }, 'radios')
      setTimeout(() => {
        const s = useStore.getState()
        if (inFlightAsks.has(askId) && s.loading && s.tab === 'radio' && askId === latestRadiosAskId) {
          inFlightAsks.delete(askId)
          useStore.setState({ loading: false })
        }
      }, 4000)
    } else if (tab === 'my') {
      fetchMyCategoryData(useStore.getState().myCategory)
    }
  }

  function selectMyCategory(category: TMyCategory): void {
    useStore.setState({ myCategory: category })
    fetchMyCategoryData(category)
  }

  function selectDiscoverChart(chartId: string): void {
    useStore.setState({ discoverChartId: chartId })
    loadDiscoverChart(chartId)
  }

  function searchSongs(query: string): void {
    if (!query.trim()) return
    useStore.setState({ loading: isInHost(), searchQuery: query })
    sendAsk({ ask: 'search', query: query.trim() }, 'search')
  }

  function openCollection(
    playlist: CnMusicPlaylist,
    kind: CollectionKind,
    subtitle: string | undefined,
    isSynthetic: boolean,
    question: Record<string, unknown>,
    askKind: 'playlistTracks' | 'radioCollection' | 'artistSongs',
    fallback: (m: CnMusicMockFixtures<TTrack>) => TTrack[],
  ): void {
    const { currentPlaylist, tracks } = useStore.getState()
    if (!currentPlaylist && savedTabTracks === null) {
      savedTabTracks = tracks
    }

    if (!isInHost() || isSynthetic) {
      const seq = (latestPlaylistTracksAskId = nextAskId++)
      useStore.setState({
        loading: false,
        currentPlaylist: playlist,
        currentCollectionKind: kind,
        currentCollectionSubtitle: subtitle,
      })
      withMock((m) => {
        if (latestPlaylistTracksAskId === seq) {
          useStore.setState({ tracks: fallback(m) })
        }
      })
      return
    }

    useStore.setState({
      loading: true,
      currentPlaylist: playlist,
      currentCollectionKind: kind,
      currentCollectionSubtitle: subtitle,
      tracks: [],
    })
    const askId = sendAsk(question, askKind, { playlistId: playlist.id })
    setTimeout(() => {
      const s = useStore.getState()
      if (
        inFlightAsks.has(askId) &&
        s.loading &&
        s.currentPlaylist?.id === playlist.id &&
        askId === latestPlaylistTracksAskId
      ) {
        inFlightAsks.delete(askId)
        withMock((m) => {
          if (latestPlaylistTracksAskId === askId) {
            useStore.setState({ tracks: fallback(m), loading: false })
          }
        })
      }
    }, 6000)
  }

  function selectPlaylist(playlist: CnMusicPlaylist): void {
    openCollection(
      playlist,
      'playlist',
      undefined,
      config.isSyntheticPlaylist(playlist.id),
      { ask: 'playlistTracks', playlistId: playlist.id },
      'playlistTracks',
      (m) => m.getFallbackTracksForPlaylist(playlist),
    )
  }

  function selectRadio(radio: CnMusicRadio): void {
    const asPlaylist: CnMusicPlaylist = {
      id: radio.id,
      name: radio.name,
      coverImgUrl: radio.picUrl,
      trackCount: radio.programCount,
      playCount: radio.subCount,
    }
    openCollection(
      asPlaylist,
      'radio',
      config.radioSubtitle(radio),
      radio.id.startsWith('radio_'),
      { ask: config.radioQuestion, radioId: radio.id },
      'radioCollection',
      (m) => m.getFallbackTracksForRadio(radio),
    )
  }

  function selectArtist(artist: CnMusicArtist): void {
    const asPlaylist: CnMusicPlaylist = {
      id: artist.id,
      name: artist.name,
      coverImgUrl: artist.picUrl,
      trackCount: artist.musicSize ?? 0,
    }
    openCollection(
      asPlaylist,
      'artist',
      artist.albumSize ? `${artist.albumSize} 张专辑` : config.artistDefaultSubtitle,
      artist.id.startsWith('artist_'),
      { ask: 'artistSongs', artistId: artist.id },
      'artistSongs',
      (m) => m.getFallbackTracksForArtist(artist),
    )
  }

  function backToPlaylists(): void {
    latestPlaylistTracksAskId = nextAskId++
    const restoreTracks = savedTabTracks
    savedTabTracks = null
    useStore.setState({
      currentPlaylist: null,
      currentCollectionKind: 'playlist',
      currentCollectionSubtitle: undefined,
      loading: false,
      ...(restoreTracks && restoreTracks.length > 0 ? { tracks: restoreTracks } : {}),
    })
  }

  function togglePlayMode(): void {
    const modes: CnMusicPlayMode[] = ['loop', 'shuffle', 'single']
    const current = useStore.getState().playMode
    useStore.setState({ playMode: modes[(modes.indexOf(current) + 1) % modes.length] })
  }

  function toggleLike(trackId: string): void {
    const { likedTrackIds } = useStore.getState()
    const exists = likedTrackIds.includes(trackId)
    useStore.setState({
      likedTrackIds: exists ? likedTrackIds.filter((id) => id !== trackId) : [...likedTrackIds, trackId],
    })
  }

  function toggleQueue(open?: boolean): void {
    useStore.setState((s) => ({ queueOpen: open !== undefined ? open : !s.queueOpen }))
  }

  function toggleFullscreenPlayer(open?: boolean): void {
    useStore.setState((s) => ({ nowPlaying: open !== undefined ? open : !s.nowPlaying }))
  }

  function clearQueue(): void {
    useStore.setState({ queue: [], queueIndex: -1 })
  }

  function removeFromQueue(index: number): void {
    const { queue, queueIndex } = useStore.getState()
    const newQueue = queue.filter((_, i) => i !== index)
    let newIndex = queueIndex
    if (index < queueIndex) {
      newIndex = queueIndex - 1
    } else if (index === queueIndex) {
      newIndex = Math.min(queueIndex, newQueue.length - 1)
    }
    useStore.setState({ queue: newQueue, queueIndex: newIndex })
  }

  function playQueueTrack(index: number): void {
    const { queue } = useStore.getState()
    const track = queue[index]
    if (track) play(track, queue, index)
  }

  function isPlaybackPending(): boolean {
    return playbackPendingTrackId !== null
  }

  function formatPlaybackNotice(notice: PlaybackNotice): string {
    if (notice.reason === 'login_required') {
      return '播放 QQ 音乐需要先扫码登录账号（支持 QQ / 微信扫码）'
    }
    const base =
      notice.reason === 'vip_required'
        ? `「${notice.title}」需要${config.vipTierName}`
        : `「${notice.title}」暂无可用音源`
    if (notice.skippedTo) {
      return `${base}，已为您自动播放「${notice.skippedTo}」`
    }
    return notice.reason === 'vip_required' ? `${base}，当前队列暂无其他可播曲目` : `${base}，请切换其他歌曲`
  }

  function dismissPlaybackNotice(): void {
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    useStore.setState({ playbackNotice: null })
  }

  function setPlaybackNotice(notice: PlaybackNotice | null, autoHideMs = 5500): void {
    if (noticeTimer) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    useStore.setState({ playbackNotice: notice })
    if (notice && autoHideMs > 0) {
      noticeTimer = setTimeout(() => {
        noticeTimer = null
        const curr = useStore.getState().playbackNotice
        if (curr?.trackId === notice.trackId && curr?.skippedTo === notice.skippedTo) {
          useStore.setState({ playbackNotice: null })
        }
      }, autoHideMs)
    }
  }

  function receiveState(
    signedIn: boolean | null,
    playing: boolean | null,
    signingIn: boolean,
    nickname?: string | null,
    avatarUrl?: string | null,
    vipType?: number | null,
  ): void {
    const prevState = useStore.getState()
    const prevSignedIn = prevState.signedIn
    if (signedIn !== prevSignedIn) {
      vipBlockedForSession = false
      autoSkipVisitedIds.clear()
      if (signedIn) {
        const clearVipBlock = (t: TTrack): TTrack => (config.isVipTrack(t) ? { ...t, playable: true } : t)
        useStore.setState((s) => ({
          tracks: s.tracks.map(clearVipBlock),
          queue: s.queue.map(clearVipBlock),
          playbackNotice: null,
        }))
      } else if (signedIn === false) {
        playbackWanted = false
        useStore.setState({ userProfile: null })
      }
    }

    let nextProfile = signedIn === false ? null : prevState.userProfile
    if (signedIn && (nickname !== undefined || avatarUrl !== undefined || vipType !== undefined)) {
      const hasIncoming =
        (nickname !== null && nickname !== undefined && nickname !== '') ||
        (avatarUrl !== null && avatarUrl !== undefined && avatarUrl !== '') ||
        (typeof vipType === 'number' && Number.isFinite(vipType))
      if (hasIncoming) {
        nextProfile = {
          nickname: nickname || prevState.userProfile?.nickname || config.defaultUserNickname,
          avatarUrl: avatarUrl || prevState.userProfile?.avatarUrl,
          vipType: typeof vipType === 'number' ? vipType : prevState.userProfile?.vipType,
        }
      }
    }

    const keepActivePlaying =
      signedIn !== false &&
      playing === false &&
      (playbackWanted || playbackPendingTrackId !== null || prevState.playing === true)

    useStore.setState({
      signedIn,
      signingIn,
      userProfile: nextProfile,
      playing: signedIn === false ? false : keepActivePlaying ? prevState.playing : playing,
    })

    const state = useStore.getState()
    if (signedIn && state.tab === 'my') {
      if (
        config.radioMode === 'myCategory' &&
        state.myCategory === 'radio' &&
        (!prevSignedIn || state.radios.every((r) => r.id.startsWith('radio_')))
      ) {
        sendAsk({ ask: 'userRadios' }, 'userRadios')
      } else if (
        state.myCategory === 'artist' &&
        (!prevSignedIn || state.artists.every((a) => a.id.startsWith('artist_')))
      ) {
        sendAsk({ ask: 'userArtists' }, 'userArtists')
      } else if (!prevSignedIn || state.playlists.every((p) => p.id.startsWith('user_'))) {
        sendAsk({ ask: 'userPlaylists' }, 'userPlaylists')
      }
    }
    if (!state.currentPlaylist && state.tab === 'recommend' && state.tracks.length <= 5) {
      sendAsk({ ask: 'recommend' }, 'recommend')
    }
  }

  function receiveAnswer(
    id: number,
    failed?: boolean,
    _error?: string,
    songs?: TTrack[] | null,
    playlists?: CnMusicPlaylist[] | null,
    lyric?: string | null,
    radios?: CnMusicRadio[] | null,
    artists?: CnMusicArtist[] | null,
  ): void {
    const meta = inFlightAsks.get(id)
    if (meta) inFlightAsks.delete(id)
    const state = useStore.getState()

    if (!failed) {
      if (
        config.supportsLyrics &&
        (meta?.kind === 'lyrics' ||
          (lyric !== undefined && lyric !== null && !songs && !playlists && !radios && !artists))
      ) {
        if (!meta || id === latestLyricsAskId) {
          useStore.setState({
            lyrics: parseLrc(lyric),
            lyricsTrackId: meta?.trackId ?? state.lyricsTrackId,
            lyricsLoading: false,
          })
        }
        return
      }

      if (Array.isArray(playlists)) {
        const uniquePlaylists = dedupeById(playlists)
        if (meta?.kind === 'userPlaylists' || (!meta && state.tab === 'my')) {
          if (!meta || id === latestUserPlaylistsAskId) {
            if (uniquePlaylists.length > 0 || isInHost() || !config.fallbackEmptyUserPlaylists) {
              useStore.setState({ playlists: uniquePlaylists, loading: false })
            } else {
              withMock((m) => useStore.setState({ playlists: m.userPlaylists, loading: false }))
            }
          }
        } else if (meta?.kind === 'recommend' || (!meta && state.tab === 'recommend')) {
          if (!meta || id === latestRecommendAskId) {
            if (uniquePlaylists.length > 0) {
              useStore.setState({ recommendedPlaylists: uniquePlaylists, loading: false })
            } else if (isInHost()) {
              useStore.setState({ loading: false })
            } else {
              withMock((m) => useStore.setState({ recommendedPlaylists: m.recommendedPlaylists, loading: false }))
            }
          }
        }
      }

      if (Array.isArray(radios)) {
        const uniqueRadios = dedupeById(radios)
        if (!meta || ((meta.kind === 'userRadios' || meta.kind === 'radios') && id === latestRadiosAskId)) {
          if (config.radioMode === 'topTab' && uniqueRadios.length === 0 && !isInHost()) {
            withMock((m) => useStore.setState({ radios: m.userRadios, loading: false }))
          } else {
            useStore.setState({ radios: uniqueRadios, loading: false })
          }
        }
      }

      if (Array.isArray(artists)) {
        const uniqueArtists = dedupeById(artists)
        if (!meta || (meta.kind === 'userArtists' && id === latestUserArtistsAskId)) {
          useStore.setState({ artists: uniqueArtists, loading: false })
        }
      }

      if (Array.isArray(songs)) {
        const uniqueSongs = dedupeById(songs)
        if (meta?.kind === 'playlistTracks' || meta?.kind === 'radioCollection' || meta?.kind === 'artistSongs') {
          const activePlaylist = state.currentPlaylist
          if (id === latestPlaylistTracksAskId && activePlaylist && activePlaylist.id === meta.playlistId) {
            if (
              uniqueSongs.length > 0 ||
              meta.kind === 'radioCollection' ||
              meta.kind === 'artistSongs' ||
              (activePlaylist.trackCount ?? 0) === 0
            ) {
              useStore.setState({ tracks: uniqueSongs, loading: false })
            } else {
              withMock((m) => {
                if (latestPlaylistTracksAskId === id) {
                  useStore.setState({ tracks: m.getFallbackTracksForPlaylist(activePlaylist), loading: false })
                }
              })
            }
          }
        } else if (meta) {
          if (id === latestTabTracksAskId && !state.currentPlaylist) {
            if ((config.service === 'qqmusic' && meta.kind === 'search') || uniqueSongs.length > 0 || isInHost()) {
              useStore.setState({ tracks: uniqueSongs, loading: false })
            } else {
              withMock((m) => useStore.setState({ tracks: m.tracks, loading: false }))
            }
          }
        } else if (!state.currentPlaylist && state.tab === 'recommend') {
          if (uniqueSongs.length > 0 || isInHost()) {
            useStore.setState({ tracks: uniqueSongs, loading: false })
          } else {
            withMock((m) => useStore.setState({ tracks: m.tracks, loading: false }))
          }
        }
      }

      if (typeof lyric === 'string') {
        useStore.setState({ lyrics: parseLrc(lyric), lyricsLoading: false })
      }
      return
    }

    if (meta?.kind === 'lyrics') {
      if (id === latestLyricsAskId) {
        useStore.setState({ lyrics: { synced: false, lines: [] }, lyricsLoading: false })
      }
    } else if (meta?.kind === 'playlistTracks' || meta?.kind === 'radioCollection' || meta?.kind === 'artistSongs') {
      const activePlaylist = state.currentPlaylist
      if (id === latestPlaylistTracksAskId && activePlaylist && activePlaylist.id === meta.playlistId) {
        if (meta.kind === 'playlistTracks') {
          withMock((m) => {
            if (latestPlaylistTracksAskId === id) {
              useStore.setState({ tracks: m.getFallbackTracksForPlaylist(activePlaylist), loading: false })
            }
          })
        } else {
          useStore.setState({ tracks: [], loading: false })
        }
      }
    } else if (meta?.kind === 'userPlaylists') {
      if (id === latestUserPlaylistsAskId) {
        if (isInHost() || !config.fallbackEmptyUserPlaylists) {
          useStore.setState({ loading: false })
        } else {
          withMock((m) =>
            useStore.setState((s) => ({
              playlists: s.playlists.length > 0 ? s.playlists : m.userPlaylists,
              loading: false,
            })),
          )
        }
      }
    } else if (meta?.kind === 'userRadios' || meta?.kind === 'radios') {
      if (id === latestRadiosAskId) useStore.setState({ loading: false })
    } else if (meta?.kind === 'userArtists') {
      if (id === latestUserArtistsAskId) useStore.setState({ loading: false })
    } else if (meta) {
      if (id === latestTabTracksAskId) useStore.setState({ loading: false })
    } else if (state.currentPlaylist) {
      const activePlaylist = state.currentPlaylist
      withMock((m) => useStore.setState({ tracks: m.getFallbackTracksForPlaylist(activePlaylist), loading: false }))
    } else {
      useStore.setState({ loading: false })
    }
  }

  function show(change: Partial<CnMusicPlayback>): void {
    const { playback } = useStore.getState()
    if (!playback) return
    const now = performance.now()
    useStore.setState({
      playback: { ...playback, position: positionOf(playback, now), at: now, ...change },
      ...(change.status ? { playing: change.status === 'playing' } : {}),
    })
  }

  function startPlayTrack(
    track: TTrack,
    list?: TTrack[],
    index?: number,
    clearNotice = true,
    direction: 1 | -1 = 1,
    fromEnded = false,
  ): void {
    const { queue } = useStore.getState()
    const currentList = list || (queue.length > 0 ? queue : [track])
    const foundIdx = index !== undefined ? index : currentList.findIndex((t) => t.id === track.id)
    const idx = foundIdx >= 0 ? foundIdx : 0

    playSessionSeq++
    lastEndedSessionKey = null
    ignoreDuplicateEndTrackId = fromEnded && track.id === lastEndedTrackId ? track.id : null
    if (!fromEnded) {
      lastEndedTrackId = null
    }
    playbackPendingTrackId = track.id
    playbackWanted = true
    autoSkipVisitedIds.add(track.id)
    if (clearNotice) {
      dismissPlaybackNotice()
    }

    send({ action: 'play', track })
    useStore.setState({
      playback: {
        title: track.title,
        artist: track.artist,
        artwork: track.artwork,
        duration: track.duration || 240,
        position: 0,
        status: 'playing',
        trackId: track.id,
        at: performance.now(),
      },
      playing: true,
      queue: currentList,
      queueIndex: idx,
      direction,
    })
    if (config.supportsLyrics) {
      requestLyrics(track.id, track.songId)
    }
  }

  function advanceOnTrackEnd(endedTrackId?: string): void {
    const { queue, queueIndex, tracks, playMode, signedIn, playback } = useStore.getState()
    const activeList = queue.length > 0 ? queue : tracks
    if (activeList.length === 0) {
      playbackWanted = false
      playbackPendingTrackId = null
      useStore.setState((s) => ({
        playing: false,
        playback: s.playback ? { ...s.playback, status: 'paused', at: performance.now() } : null,
      }))
      return
    }

    const currentIdx = resolveCurrentQueueIndex(activeList, queueIndex, endedTrackId || playback?.trackId)
    const endedId = activeList[currentIdx]?.id || endedTrackId || playback?.trackId || null
    lastEndedTrackId = endedId
    autoSkipVisitedIds.clear()

    if (playMode === 'single') {
      const sameTrack = activeList[currentIdx]
      if (sameTrack) startPlayTrack(sameTrack, activeList, currentIdx, true, 1, true)
      return
    }

    const assumeNoVip = vipBlockedForSession || !signedIn
    let nextIdx = findNextPlayableIndex(activeList, currentIdx, 1, playMode, autoSkipVisitedIds, assumeNoVip)
    if (nextIdx < 0 && activeList.length === 1 && !isTrackVipLocked(activeList[0], assumeNoVip)) {
      nextIdx = 0
    }

    if (nextIdx >= 0 && activeList[nextIdx]) {
      startPlayTrack(activeList[nextIdx], activeList, nextIdx, true, 1, true)
      return
    }

    playbackWanted = false
    playbackPendingTrackId = null
    useStore.setState((s) => ({
      playing: false,
      playback: s.playback ? { ...s.playback, status: 'paused', at: performance.now() } : null,
    }))
  }

  function receivePlayback(playback: CnMusicPlayback | null): void {
    if (!playback) {
      playbackPendingTrackId = null
      playbackWanted = false
      ignoreDuplicateEndTrackId = null
      useStore.setState({ playback: null, playing: false })
      return
    }

    if (playbackPendingTrackId !== null && playback.trackId && playback.trackId !== playbackPendingTrackId) {
      return
    }

    const state = useStore.getState()
    const activeTrack = state.queue[state.queueIndex]
    const targetTrackId = playback.trackId || activeTrack?.id || playback.title

    if (playback.error === 'ended') {
      if (playback.trackId && playback.trackId === ignoreDuplicateEndTrackId) return
      const matchesCurrent =
        !playback.trackId ||
        activeTrack?.id === playback.trackId ||
        state.playback?.trackId === playback.trackId ||
        playback.title === state.playback?.title
      if (!matchesCurrent) return

      const endKey = `${playSessionSeq}:${targetTrackId}`
      if (endKey === lastEndedSessionKey) return

      const shouldAdvance =
        playbackWanted ||
        state.playing === true ||
        (playback.trackId !== undefined && playback.trackId === playbackPendingTrackId)

      playbackStartedInHost = true
      lastEndedSessionKey = endKey

      if (shouldAdvance && (state.queue.length > 0 || state.tracks.length > 0)) {
        advanceOnTrackEnd(playback.trackId)
        return
      }

      playbackPendingTrackId = null
      playbackWanted = false
      useStore.setState({
        playback: { ...playback, status: 'paused', at: performance.now() },
        playing: false,
      })
      return
    }

    if (config.supportsLoginRequired && playback.error === 'login_required') {
      const matchesCurrent =
        !playback.trackId ||
        activeTrack?.id === playback.trackId ||
        state.playback?.trackId === playback.trackId ||
        playback.title === state.playback?.title
      if (!matchesCurrent) return

      playbackPendingTrackId = null
      playbackWanted = false
      useStore.setState({
        playback: { ...playback, position: 0, status: 'paused', at: performance.now() },
        playing: false,
      })
      setPlaybackNotice({ trackId: targetTrackId, title: playback.title, reason: 'login_required' }, 0)
      return
    }

    if (playback.error === 'vip_required' || playback.error === 'unavailable') {
      const matchesCurrent =
        !playback.trackId ||
        activeTrack?.id === playback.trackId ||
        state.playback?.trackId === playback.trackId ||
        playback.title === state.playback?.title
      if (!matchesCurrent) return

      const wasActiveOrPending =
        playbackWanted ||
        state.playing === true ||
        (playback.trackId !== undefined && playback.trackId === playbackPendingTrackId)

      playbackPendingTrackId = null
      if (!wasActiveOrPending) {
        playbackWanted = false
        useStore.setState({
          playback: { ...playback, status: 'paused', at: performance.now() },
          playing: false,
        })
        return
      }

      const reason = playback.error
      if (reason === 'vip_required') vipBlockedForSession = true
      markTrackUnplayable(targetTrackId, reason)
      autoSkipVisitedIds.add(targetTrackId)

      const updatedQueue = useStore.getState().queue
      const assumeNoVip = vipBlockedForSession || !state.signedIn
      const nextIdx = findNextPlayableIndex(
        updatedQueue,
        state.queueIndex,
        1,
        state.playMode,
        autoSkipVisitedIds,
        assumeNoVip,
      )

      if (nextIdx >= 0 && updatedQueue[nextIdx]) {
        const nextTrack = updatedQueue[nextIdx]
        setPlaybackNotice({ trackId: targetTrackId, title: playback.title, reason, skippedTo: nextTrack.title }, 5500)
        startPlayTrack(nextTrack, updatedQueue, nextIdx, false, 1)
        return
      }

      playbackWanted = false
      useStore.setState({
        playback: { ...playback, position: 0, status: 'paused', at: performance.now() },
        playing: false,
      })
      setPlaybackNotice({ trackId: targetTrackId, title: playback.title, reason }, 0)
      return
    }

    playbackStartedInHost = true
    if (playback.status === 'playing') {
      playbackPendingTrackId = null
      playbackWanted = true
      lastEndedSessionKey = null
      ignoreDuplicateEndTrackId = null
      autoSkipVisitedIds.clear()
    } else {
      const nearEnd = playback.duration > 0 && playback.position >= playback.duration - 1
      if (!nearEnd) playbackWanted = false
    }
    useStore.setState({
      playback: { ...playback, at: performance.now() },
      playing: playback.status === 'playing',
    })
  }

  function play(track?: TTrack, list?: TTrack[], index?: number): void {
    if (track) {
      autoSkipVisitedIds.clear()
      startPlayTrack(track, list, index, true, 1)
    } else {
      autoSkipVisitedIds.clear()
      playbackWanted = true
      lastEndedSessionKey = null
      ignoreDuplicateEndTrackId = null
      dismissPlaybackNotice()
      send({ action: 'play' })
      show({ status: 'playing' })
    }
  }

  function playShuffled(list: TTrack[]): void {
    if (list.length === 0) return
    const { signedIn } = useStore.getState()
    const assumeNoVip = vipBlockedForSession || !signedIn
    const playable = list
      .map((track, index) => ({ track, index }))
      .filter(({ track }) => !isTrackVipLocked(track, assumeNoVip))
    const pool = playable.length > 0 ? playable : list.map((track, index) => ({ track, index }))
    const picked = pool[Math.floor(Math.random() * pool.length)]
    if (!picked) return
    useStore.setState({ playMode: 'shuffle' })
    play(picked.track, list, picked.index)
  }

  function playOrPause(): void {
    const { playing, playback, queue, queueIndex, playbackNotice } = useStore.getState()
    if (playing || playbackPendingTrackId !== null) {
      playbackWanted = false
      playbackPendingTrackId = null
      send({ action: 'pause' })
      show({ status: 'paused' })
    } else {
      const idx = resolveCurrentQueueIndex(queue, queueIndex, playback?.trackId)
      const currentTrack = queue[idx]
      if ((!playback || !playbackStartedInHost || playbackNotice) && currentTrack) {
        play(currentTrack, queue, idx)
      } else {
        playbackWanted = true
        lastEndedSessionKey = null
        ignoreDuplicateEndTrackId = null
        playbackPendingTrackId = playback?.trackId || currentTrack?.id || null
        send({ action: 'play' })
        show({ status: 'playing' })
      }
    }
  }

  function skip(direction: 1 | -1): boolean {
    const { queue, queueIndex, playMode, signedIn, playback } = useStore.getState()
    if (queue.length === 0) return false

    autoSkipVisitedIds.clear()
    const assumeNoVip = vipBlockedForSession || !signedIn
    const currentIdx = resolveCurrentQueueIndex(queue, queueIndex, playback?.trackId)
    const skipMode: CnMusicPlayMode = playMode === 'shuffle' ? 'shuffle' : 'loop'
    let nextIdx = findNextPlayableIndex(queue, currentIdx, direction, skipMode, autoSkipVisitedIds, assumeNoVip)
    if (nextIdx < 0) {
      nextIdx = (currentIdx + direction + queue.length) % queue.length
    }

    const nextTrack = queue[nextIdx]
    if (nextTrack) {
      startPlayTrack(nextTrack, queue, nextIdx, true, direction)
      return true
    }
    return false
  }

  function seek(seconds: number): void {
    lastEndedSessionKey = null
    ignoreDuplicateEndTrackId = null
    send({ action: 'seek', seconds })
    show({ position: Math.max(0, seconds) })
  }

  function sendVolume(percent: number): void {
    const clamped = Number.isFinite(percent) ? Math.min(1, Math.max(0, percent)) : 1
    send({ action: 'volume', percent: Math.round(clamped * 100) })
  }

  function setVolume(percent: number): void {
    const volume = Number.isFinite(percent) ? Math.min(1, Math.max(0, percent)) : 1
    useStore.setState({ volume })
    sendVolume(volume)
  }

  function setNowPlaying(open: boolean): void {
    useStore.setState({ nowPlaying: open })
  }

  function usePreviewPlaybackEnd(): void {
    const playing = useStore((s) => Boolean(s.playing))
    useEffect(() => {
      if (!playing || isInHost()) return
      const timer = setInterval(() => {
        const { playback } = useStore.getState()
        if (
          playback &&
          playback.status === 'playing' &&
          playback.duration > 0 &&
          positionOf(playback, performance.now()) >= playback.duration
        ) {
          advanceOnTrackEnd(playback.trackId)
        }
      }, 400)
      return () => clearInterval(timer)
    }, [playing])
  }

  function useMediaSource(): { source: MediaSource; artwork: string | null } | null {
    const display = useStore(
      useShallow((s) =>
        s.playback
          ? {
              title: s.playback.title,
              artist: s.playback.artist,
              artwork: s.playback.artwork ?? null,
              status: s.playback.status === 'playing' ? ('playing' as const) : ('paused' as const),
              duration: s.playback.duration,
              playMode: s.playMode,
            }
          : null,
      ),
    )
    return useMemo(() => {
      if (!display) return null
      return {
        artwork: display.artwork,
        source: {
          id: `westplay-${config.service}`,
          service: config.service,
          title: display.title,
          artist: display.artist,
          album: config.albumName,
          artwork: display.artwork,
          status: display.status,
          positionMs: 0,
          positionAt: 0,
          durationMs: display.duration * 1000,
          controls: { playPause: true, next: true, previous: true, shuffle: true, repeat: true },
          shuffle: display.playMode === 'shuffle',
          repeat: display.playMode === 'single' ? 'track' : 'list',
        },
      }
    }, [display])
  }

  function releaseResource(): void {
    inFlightAsks.clear()
    savedTabTracks = null
    playbackStartedInHost = false
    playbackPendingTrackId = null
    playbackWanted = false
    playSessionSeq++
    lastEndedSessionKey = null
    lastEndedTrackId = null
    ignoreDuplicateEndTrackId = null
    autoSkipVisitedIds.clear()
    if (noticeTimer !== null) clearTimeout(noticeTimer)
    noticeTimer = null
    const before = useStore.getState()
    const kept = {
      signedIn: before.signedIn,
      volume: before.volume,
      playMode: before.playMode,
      likedTrackIds: before.likedTrackIds,
      userProfile: before.userProfile,
    }
    useStore.setState({
      ...useStore.getInitialState(),
      ...kept,
      tracks: [],
      playlists: [],
      radios: [],
      artists: [],
      recommendedPlaylists: [],
      queue: [],
      playback: null,
      playing: false,
      lyrics: null,
      lyricsTrackId: null,
      lyricsLoading: false,
    })
  }

  return {
    useStore,
    hydratePreview,
    sendStart,
    sendSignIn,
    sendSignOut,
    selectTab,
    selectMyCategory,
    selectDiscoverChart,
    searchSongs,
    selectPlaylist,
    selectRadio,
    selectArtist,
    backToPlaylists,
    togglePlayMode,
    toggleLike,
    toggleQueue,
    toggleFullscreenPlayer,
    clearQueue,
    removeFromQueue,
    playQueueTrack,
    isPlaybackPending,
    formatPlaybackNotice,
    dismissPlaybackNotice,
    receiveState,
    receiveAnswer,
    advanceOnTrackEnd,
    receivePlayback,
    positionOf,
    play,
    playShuffled,
    playOrPause,
    skip,
    seek,
    sendVolume,
    setVolume,
    setNowPlaying,
    requestLyrics,
    usePreviewPlaybackEnd,
    useMediaSource,
    releaseResource,
  }
}
