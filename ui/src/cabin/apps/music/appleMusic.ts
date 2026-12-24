import { useEffect, useMemo, useState } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { createAsking } from '../asking'
import { isFading, stopFade } from '../fade'
import {
  type AppleMusicAnswers,
  type AppleMusicCommand,
  type AppleMusicItem,
  type AppleMusicPlayback,
  type AppleMusicQuestion,
  type AppleMusicRepeat,
  type AppleMusicSection,
  type AppleMusicShelf,
  type AppleMusicTrack,
  isInHost,
  postToHost,
} from '../../../shared/host'
import type { MediaSource } from '../../../shared/media'
import { positionOf } from './time'

let previewModule: typeof import('./preview') | null = null
let previewModulePromise: Promise<typeof import('./preview')> | null = null

export function loadPreview(): Promise<typeof import('./preview')> {
  if (previewModule) return Promise.resolve(previewModule)
  if (!previewModulePromise) {
    previewModulePromise = import('./preview').then((m) => {
      previewModule = m
      return m
    })
  }
  return previewModulePromise
}

function previewAnswerLazy<Q extends Question>(question: Q): Promise<Answers[Q['ask']]> {
  return loadPreview().then((m) => m.previewAnswer(question))
}

export { positionOf } from './time'

export type {
  AppleMusicArtist,
  AppleMusicCollection,
  AppleMusicItem,
  AppleMusicLibrary,
  AppleMusicPage,
  AppleMusicResults,
  AppleMusicSection,
  AppleMusicShelf,
  AppleMusicTrack,
} from '../../../shared/host'

/**
 * The Music app's state: Apple Music, WestPlay's own app in the look of Apple's own (iPadOS 26's Music, its
 * Now Playing CarPlay's). Apple Music's web player, run by the host in a hidden WebView (crates/host
 * apple_music.rs), plays and answers the app's questions (Home, New, Radio, the Library, a search, an album's
 * songs) from its own page, through MusicKit. The app shows what it asked for at once (a song pressed plays
 * here before Apple Music says so), then follows what Apple Music says plays. In a plain browser an invented
 * preview answers and plays (preview.ts).
 *
 * Signed out, Apple Music is what its web player is then: New, Radio and Search, every song playing as its
 * 90-second preview. Signing in is MusicKit's own window on the PC's desktop. The host says whether it's
 * signed in, nothing more of the account. Nothing of the account is kept: answers are only shown (and held for
 * this session, to go back to).
 */

export type Question = AppleMusicQuestion
export type Answers = AppleMusicAnswers
export type Repeat = AppleMusicRepeat

export type Tab = 'home' | 'new' | 'radio' | 'library' | 'search'
export const TABS: readonly Tab[] = ['home', 'new', 'radio', 'library', 'search']

/** A page over a tab's own (the card pressed, to show at once while its page comes). */
export type View =
  | { id: number; kind: 'collection'; item: AppleMusicItem }
  | { id: number; kind: 'artist'; item: AppleMusicItem }
  | { id: number; kind: 'curator'; item: AppleMusicItem }
  | { id: number; kind: 'results'; query: string }
  | { id: number; kind: 'library'; shelf: AppleMusicShelf; folder?: AppleMusicItem }
  /** A section's See All: all of it. */
  | { id: number; kind: 'section'; section: AppleMusicSection }

/** Where what plays plays from. */
export interface PlayContext {
  id: string
  name: string
  kind: AppleMusicItem['kind']
}

/** What plays: the song (`index` of `tracks`), those after it, where it plays from (`null`: a song on its
 * own, or not known), and how far. */
export interface Playback {
  context: PlayContext | null
  tracks: AppleMusicTrack[]
  index: number
  /** Current track's index inside the playlist/album/song-list queue (for resuming after a restart). */
  queueIndex?: number
  /** Original list of song ids when playing a song list / artist top songs without a collection container. */
  queueIds?: string[]
  /** True when `tracks` is `[current, ...hostNext]` from `apple_music.js` (already wrapped on Repeat All). */
  hosted?: boolean
  /** True when hydrated from storage (or kept across idle WebView release) before live playback resumes. */
  restored?: boolean
  /** Whether the session that saved this snapshot was signed in (used to drop mismatched snapshots on startup). */
  savedSignedIn?: boolean
  playing: boolean
  /** Playing as asked, its sound not come yet: its time held still (its bar breathes). */
  loading: boolean
  /** Seconds into the song at `at` (`performance.now()`), running on from there while it plays. */
  position: number
  at: number
  /** How long it plays: the song's length, or its preview's (90 seconds). */
  duration: number
  preview: boolean
  shuffle: boolean
  repeat: Repeat
  /** The player's volume, 0 to 1 (`null`: not known yet). */
  volume: number | null
  /** The way the last change of song went (Now Playing's cover slides that way). */
  direction: 1 | -1
}

/** How a list of the Library shows: as a grid or a list, sorted (`null`: as Apple Music sorts it), all of it or
 * only the favourites. */
export interface LibraryLook {
  view: 'grid' | 'list'
  sort: string | null
  filter: 'all' | 'favorites'
}

/** Each list as it starts (Apple's): playlists and songs as lists, albums and artists as grids. */
const LIBRARY_LOOKS: Record<AppleMusicShelf, LibraryLook> = {
  recent: { view: 'grid', sort: null, filter: 'all' },
  playlists: { view: 'list', sort: null, filter: 'all' },
  albums: { view: 'grid', sort: null, filter: 'all' },
  artists: { view: 'list', sort: null, filter: 'all' },
  songs: { view: 'list', sort: null, filter: 'all' },
}

/** Why the sign-in prompt shows: to play in full, to keep something in the Library, to favourite, or to create a station. */
export type Prompt = 'library' | 'favorite' | 'station'

interface AppleMusicState {
  /** Whether Apple Music's web player is signed in (the host says): `null` until it knows. */
  signedIn: boolean | null
  playing: boolean | null
  signingIn: boolean
  /** The account's picture (its Apple Music profile's), only shown. */
  avatar: string | null

  tab: Tab
  /** Each tab's pages over its own, the one showing last (each tab is kept where it was left). */
  views: Record<Tab, View[]>
  /** Now Playing is open, over the app. */
  nowPlaying: boolean
  /** Now Playing shows Up Next in the cover's place. */
  queue: boolean
  /** Now Playing shows the song's words in the cover's place. */
  lyrics: boolean
  playback: Playback | null
  /** Favourites as changed in this session, by song (Apple Music's own answers say the rest). */
  favorites: Record<string, boolean>
  /** Added to the Library in this session, by id. */
  added: Record<string, boolean>
  /** Seed song/artist id currently creating a radio station (`null` when idle). */
  creatingStation: string | null
  /** "Added to Library": the toast showing. */
  toast: { text: string; id: number } | null
  /** Searches' picks, newest first: Recently Searched. */
  recent: AppleMusicItem[]
  /** The sign-in prompt, over the app. */
  prompt: Prompt | null
  /** Plays Apple Music didn't confirm, counted (the app says it couldn't play, each time). */
  unplayed: number
  /** How each list of the Library shows, as chosen in this session. */
  libraryLooks: Record<AppleMusicShelf, LibraryLook>
  /** Loaded cover colours by collection/artist id, refining a card's initial colour once fetched. */
  viewColors: Record<string, string>
}

const NO_VIEWS: Record<Tab, View[]> = { home: [], new: [], radio: [], library: [], search: [] }

// --- Remembering the last song played across restarts ------------------------------------------------------

export const LAST_PLAYED_KEY = 'westplay.appleMusic.last.v1'

interface SavedPlayback {
  context: PlayContext | null
  tracks: AppleMusicTrack[]
  index: number
  queueIndex: number
  queueIds?: string[]
  hosted?: boolean
  signedIn?: boolean
  position: number
  duration: number
  preview: boolean
  shuffle: boolean
  repeat: Repeat
  volume: number | null
}

let lastSavedJson: string | null = null

function hasStorage(): boolean {
  return (
    typeof localStorage !== 'undefined' &&
    typeof localStorage.getItem === 'function' &&
    typeof localStorage.setItem === 'function' &&
    typeof localStorage.removeItem === 'function'
  )
}

function isSavedTrack(value: unknown): value is AppleMusicTrack {
  if (!value || typeof value !== 'object') return false
  const track = value as Partial<AppleMusicTrack>
  return typeof track.id === 'string' && typeof track.name === 'string' && typeof track.color === 'string'
}

/** Reads the remembered last-played song from storage, waiting paused (`restored: true`); `null` if none. */
export function readSavedPlayback(now = performance.now()): Playback | null {
  if (!hasStorage()) return null
  try {
    const raw = localStorage.getItem(LAST_PLAYED_KEY)
    if (!raw) return null
    lastSavedJson = raw
    const parsed = JSON.parse(raw) as Partial<SavedPlayback>
    const tracks = Array.isArray(parsed.tracks) ? parsed.tracks.filter(isSavedTrack) : []
    if (tracks.length === 0) return null
    const index =
      typeof parsed.index === 'number' && parsed.index >= 0 && parsed.index < tracks.length
        ? Math.floor(parsed.index)
        : 0
    const duration =
      typeof parsed.duration === 'number' && Number.isFinite(parsed.duration) && parsed.duration >= 0
        ? parsed.duration
        : tracks[index].duration
    const rawPos =
      typeof parsed.position === 'number' && Number.isFinite(parsed.position) && parsed.position >= 0
        ? parsed.position
        : 0
    const position = duration > 0 ? Math.min(rawPos, duration) : rawPos
    const repeat: Repeat = parsed.repeat === 'one' || parsed.repeat === 'all' ? parsed.repeat : 'off'
    const context =
      parsed.context &&
      typeof parsed.context === 'object' &&
      typeof parsed.context.id === 'string' &&
      typeof parsed.context.kind === 'string'
        ? { id: parsed.context.id, name: String(parsed.context.name ?? ''), kind: parsed.context.kind }
        : null
    const queueIndex =
      typeof parsed.queueIndex === 'number' && Number.isFinite(parsed.queueIndex) && parsed.queueIndex >= 0
        ? Math.floor(parsed.queueIndex)
        : index
    const queueIds = Array.isArray(parsed.queueIds)
      ? parsed.queueIds.filter((id): id is string => typeof id === 'string').slice(0, 300)
      : undefined
    return {
      context,
      tracks,
      index,
      queueIndex,
      ...(queueIds?.length ? { queueIds } : {}),
      ...(parsed.hosted ? { hosted: true } : {}),
      ...(typeof parsed.signedIn === 'boolean' ? { savedSignedIn: parsed.signedIn } : {}),
      restored: true,
      playing: false,
      loading: false,
      position,
      at: now,
      duration,
      preview: Boolean(parsed.preview),
      shuffle: Boolean(parsed.shuffle),
      repeat,
      volume: typeof parsed.volume === 'number' && Number.isFinite(parsed.volume) ? parsed.volume : null,
      direction: 1,
    }
  } catch {
    return null
  }
}

/** Saves the current playback snapshot so it waits paused in the mini player after a restart. Only writes to
 * storage when the serialized snapshot actually changed. */
export function savePlayback(playback: Playback | null, now = performance.now()): void {
  if (!hasStorage()) return
  if (!playback || !currentTrack(playback)) return
  try {
    // Keep at most 60 tracks around `index` in storage so localStorage stays compact.
    let tracks = playback.tracks
    let index = playback.index
    if (tracks.length > 60) {
      const start = Math.max(0, Math.min(index, tracks.length - 60))
      tracks = tracks.slice(start, start + 60)
      index -= start
    }
    const signedIn = useAppleMusic.getState().signedIn
    const snapshot: SavedPlayback = {
      context: playback.context,
      tracks,
      index,
      queueIndex: playback.queueIndex ?? index,
      ...(playback.queueIds?.length ? { queueIds: playback.queueIds.slice(0, 300) } : {}),
      ...(playback.hosted ? { hosted: true } : {}),
      ...(typeof signedIn === 'boolean'
        ? { signedIn }
        : playback.savedSignedIn !== undefined
          ? { signedIn: playback.savedSignedIn }
          : {}),
      position: Math.round(positionOf(playback, now) * 10) / 10,
      duration: playback.duration,
      preview: playback.preview,
      shuffle: playback.shuffle,
      repeat: playback.repeat,
      volume: playback.volume,
    }
    const json = JSON.stringify(snapshot)
    if (json === lastSavedJson) return
    localStorage.setItem(LAST_PLAYED_KEY, json)
    lastSavedJson = json
  } catch {
    // Storage full or blocked.
  }
}

export function clearSavedPlayback(): void {
  lastSavedJson = null
  if (!hasStorage()) return
  try {
    localStorage.removeItem(LAST_PLAYED_KEY)
  } catch {
    // Storage blocked.
  }
}

export const useAppleMusic = create<AppleMusicState>()(() => ({
  // Outside WestPlay (a plain browser) there's no host to say: the preview starts signed out.
  signedIn: isInHost() ? null : false,
  playing: null,
  signingIn: false,
  avatar: null,
  tab: 'home',
  views: NO_VIEWS,
  nowPlaying: false,
  queue: false,
  lyrics: false,
  playback: readSavedPlayback(),
  favorites: {},
  added: {},
  creatingStation: null,
  toast: null,
  recent: [],
  prompt: null,
  unplayed: 0,
  libraryLooks: LIBRARY_LOOKS,
  viewColors: {},
}))

/** Refines the stored cover colour for a loaded album/playlist/artist page (for the full-screen backdrop). */
export function noteViewColor(id: string, color: string): void {
  if (!color || useAppleMusic.getState().viewColors[id] === color) return
  useAppleMusic.setState((state) => ({ viewColors: { ...state.viewColors, [id]: color } }))
}

/** Flush the live playback position on page exit so restarting mid-song resumes at the exact place. */
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const flush = () => {
    const playback = useAppleMusic.getState().playback
    if (playback) savePlayback(playback)
  }
  window.addEventListener('pagehide', flush)
  window.addEventListener('beforeunload', flush)
}

/** A change of how a list of the Library shows. */
export function setLibraryLook(shelf: AppleMusicShelf, change: Partial<LibraryLook>): void {
  const looks = useAppleMusic.getState().libraryLooks
  useAppleMusic.setState({ libraryLooks: { ...looks, [shelf]: { ...looks[shelf], ...change } } })
}

export function appleMusic(command: AppleMusicCommand): void {
  postToHost({ type: 'appleMusic', command })
}

// --- The account -------------------------------------------------------------------------------------------

/** How long the app waits for the web player to say before showing Apple Music signed out. */
const ACCOUNT_WAIT = 8000

/** Signed in, signed out, or not known yet (the web player starting): known by `ACCOUNT_WAIT` at the latest,
 * signed out then. */
export function useAccount(): 'in' | 'out' | 'unknown' {
  const signedIn = useAppleMusic((state) => state.signedIn)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (signedIn !== null) return
    const timer = setTimeout(() => setWaited(true), ACCOUNT_WAIT)
    return () => clearTimeout(timer)
  }, [signedIn])
  return signedIn === null ? (waited ? 'out' : 'unknown') : signedIn ? 'in' : 'out'
}

/** The preview's sign-in: as if done on the PC a moment later. */
const PREVIEW_SIGN_IN = 1800

/** MusicKit's sign-in, in a window on the PC's desktop. */
export function signIn(): void {
  useAppleMusic.setState({ prompt: null })
  if (isInHost()) {
    appleMusic({ action: 'signIn' })
    return
  }
  useAppleMusic.setState({ signingIn: true })
  setTimeout(() => useAppleMusic.setState({ signingIn: false, signedIn: true }), PREVIEW_SIGN_IN)
}

export function signOut(): void {
  playRequestGen++
  stopExpecting()
  clearSavedPlayback()
  useAppleMusic.setState({ playback: null, nowPlaying: false, avatar: null, unplayed: 0, creatingStation: null })
  if (isInHost()) appleMusic({ action: 'signOut' })
  else useAppleMusic.setState({ signedIn: false })
}

/** Signed in, or the sign-in prompt shows (why): whether to go on. */
function signedInOr(prompt: Prompt): boolean {
  if (useAppleMusic.getState().signedIn) return true
  useAppleMusic.setState({ prompt })
  return false
}

// Signed in, signed out, or switched account: forget the prior account's session and last-played song, and
// stop waiting on any in-flight play request so no stale "Couldn't play" toast appears a few seconds later.
useAppleMusic.subscribe((state, before) => {
  const authChanged = state.signedIn !== before.signedIn && before.signedIn !== null
  const accountSwitched = Boolean(before.avatar && state.avatar && before.avatar !== state.avatar)
  if (authChanged || accountSwitched) {
    playRequestGen++
    stopExpecting()
    asking.clear()
    clearSavedPlayback()
    useAppleMusic.setState({
      playback: null,
      nowPlaying: false,
      unplayed: 0,
      favorites: {},
      added: {},
      creatingStation: null,
      recent: [],
      views: NO_VIEWS,
      tab: state.signedIn ? state.tab : state.tab === 'library' || state.tab === 'home' ? 'new' : state.tab,
    })
    return
  }
  if (
    before.signedIn === null &&
    state.signedIn !== null &&
    state.playback?.restored &&
    state.playback.savedSignedIn !== undefined &&
    state.playback.savedSignedIn !== state.signedIn
  ) {
    clearSavedPlayback()
    useAppleMusic.setState({ playback: null, nowPlaying: false })
  }
})

// --- Questions ---------------------------------------------------------------------------------------------

const asking = createAsking<Question, Answers>(
  (id, question) => appleMusic({ action: 'ask', id, question }),
  previewAnswerLazy,
  isInHost,
)
/** A question's answer: as known this session, or (`fresh`, or not known) asked of Apple Music. */
export const ask = asking.ask
/** A question's answer once it comes (`null` until then), whether Apple Music failed to answer, and asking
 * again; asked again when the question changes. A page whose answer changes as Apple Music is used (Home's
 * Recently Played, the Library) gives a `refresh`: it's asked afresh when that changes (the page shown again)
 * and whenever the answer is known already (the page opened anew), the known answer shown meanwhile. */
export const useAsked = asking.useAsked
/** Apple Music's answer (`appleMusicAnswer`), for the question asked with its id. */
export const receiveAnswer = asking.receive

/** How many times a page has been shown again (a page kept under others, or a tab left, is shown again). */
export function useShownAgain(shown: boolean): number {
  const [times, setTimes] = useState(0)
  const [was, setWas] = useState(shown)
  if (shown !== was) {
    setWas(shown)
    if (shown) setTimes(times + 1)
  }
  return times
}

// --- Going around ------------------------------------------------------------------------------------------

let nextId = 1

/** A tab: pressed again where it already is, back to its own page (Apple's way). */
export function openTab(tab: Tab): void {
  const { tab: was, views } = useAppleMusic.getState()
  if (was === tab) useAppleMusic.setState({ views: { ...views, [tab]: [] } })
  else useAppleMusic.setState({ tab })
}

type Unidentified<T> = T extends unknown ? Omit<T, 'id'> : never

export function openView(view: Unidentified<View>): void {
  const { tab, views } = useAppleMusic.getState()
  useAppleMusic.setState({ views: { ...views, [tab]: [...views[tab], { ...view, id: nextId++ } as View] } })
}

/** A card pressed: its page; a station or a song plays. */
export function openItem(item: AppleMusicItem): void {
  if (item.kind === 'station' || item.kind === 'song') play(item)
  else if (item.kind === 'folder') openView({ kind: 'library', shelf: 'playlists', folder: item })
  else if (item.kind === 'artist') openView({ kind: 'artist', item })
  else if (item.kind === 'curator') openView({ kind: 'curator', item })
  else openView({ kind: 'collection', item })
}

/** A song's album, its page (Now Playing's album name, a song's own row). */
export function openAlbum(track: AppleMusicTrack): void {
  if (!track.albumId) return
  openView({
    kind: 'collection',
    item: {
      id: track.albumId,
      kind: 'album',
      name: track.album,
      by: track.artist,
      note: '',
      image: track.image,
      wide: null,
      color: track.color,
      explicit: false,
      live: false,
    },
  })
}

export function openArtist(id: string, name: string): void {
  openView({
    kind: 'artist',
    item: {
      id,
      kind: 'artist',
      name,
      by: '',
      note: '',
      image: null,
      wide: null,
      color: '#2c2c2e',
      explicit: false,
      live: false,
    },
  })
}

export function goBack(): void {
  const { tab, views } = useAppleMusic.getState()
  useAppleMusic.setState({ views: { ...views, [tab]: views[tab].slice(0, -1) } })
}

export function remember(item: AppleMusicItem): void {
  const recent = useAppleMusic.getState().recent.filter((r) => r.id !== item.id)
  useAppleMusic.setState({ recent: [item, ...recent].slice(0, 10) })
}

export function clearRecent(): void {
  useAppleMusic.setState({ recent: [] })
}

// --- Playing -----------------------------------------------------------------------------------------------

export function currentTrack(playback: Playback | null): AppleMusicTrack | null {
  return playback ? (playback.tracks[playback.index] ?? null) : null
}

/** Upcoming tracks for Up Next, with their `jumpTo` offsets. On Repeat All (`repeat === 'all'`), wraps past
 * the last song with the first songs again as they'll play. Hosted queues already arrive wrapped from
 * `apple_music.js`, so they are sliced directly without double-wrapping. */
export function upNextTracks(playback: Playback, limit = 24): { track: AppleMusicTrack; offset: number }[] {
  const { tracks, index, repeat, hosted, restored } = playback
  if (tracks.length === 0) return []
  const alreadyWrapped = hosted && (!restored || tracks.slice(index + 1).some((t) => t.id === tracks[index]?.id))
  if (alreadyWrapped || repeat !== 'all') {
    return tracks.slice(index + 1, index + 1 + limit).map((track, i) => ({ track, offset: i + 1 }))
  }
  const count = Math.min(limit, tracks.length)
  const out: { track: AppleMusicTrack; offset: number }[] = []
  for (let step = 1; step <= count; step++) {
    out.push({ track: tracks[(index + step) % tracks.length], offset: step })
  }
  return out
}

/** A change of what plays, shown at once (Apple Music then says how it really is). */
function showPlayback(change: Partial<Playback>, persist = true): void {
  const playback = useAppleMusic.getState().playback
  if (!playback) return
  const next = { ...playback, ...change }
  useAppleMusic.setState({ playback: next })
  if (persist) savePlayback(next)
}

/** Sends a Play command to MusicKit to restore a remembered/paused session from the same place in the same
 * playlist/album (or song list). */
function sendResumeRestored(
  playback: Playback,
  override?: { index?: number; songId?: string; position?: number },
): void {
  const track = currentTrack(playback)
  if (!track) return
  const targetIndex = override?.index ?? playback.queueIndex ?? playback.index
  const songId = override?.songId ?? track.id
  const pos = override?.position ?? playback.position
  const isStation = playback.context?.kind === 'station'
  const useContainer = Boolean(playback.context && playback.context.kind !== 'artist')
  const useSongs = !useContainer && Boolean(playback.queueIds?.length)
  appleMusic({
    action: 'play',
    ...(useContainer ? { id: playback.context!.id } : useSongs ? { songs: playback.queueIds } : { id: track.id }),
    index: targetIndex,
    songId,
    shuffle: playback.shuffle,
    repeat: playback.repeat,
    ...(!isStation && pos > 0 ? { position: pos } : {}),
  })
}

/** The preview's songs play their preview only, signed out (as Apple Music's do). */
const PREVIEW_LENGTH = 90

function lengthOf(track: AppleMusicTrack): number {
  return useAppleMusic.getState().signedIn ? track.duration : Math.min(PREVIEW_LENGTH, track.duration)
}

/** Monotonic generation incremented on every new play/station/auth action so stale station lookups never override newer playback. */
let playRequestGen = 0

/** Plays an album's or playlist's songs (or a list of songs: `context` null), from `index` (`null`: from the
 * start, or anywhere on shuffle). */
export function playFrom(
  context: AppleMusicItem | null,
  tracks: AppleMusicTrack[],
  index: number | null,
  shuffle?: boolean,
): void {
  if (tracks.length === 0) return
  playRequestGen++
  const was = useAppleMusic.getState().playback
  const shuffled = shuffle ?? was?.shuffle ?? false
  const start = index ?? (shuffled ? Math.floor(Math.random() * tracks.length) : 0)
  const list = !context || context.kind === 'artist'
  const queueIds = list ? tracks.map((track) => track.id) : undefined
  if (isInHost()) {
    // A list of the Library's songs, or a search's, plays as that list; an album or playlist as itself.
    appleMusic({
      action: 'play',
      ...(list ? { songs: queueIds } : { id: context.id }),
      // The song to start with, chosen here (a random one, shuffling): Apple Music starts with it.
      index: start,
      shuffle: shuffled,
    })
    expectPlaying()
  }
  const next: Playback = {
    context: context ? { id: context.id, name: context.name, kind: context.kind } : null,
    tracks,
    index: start,
    queueIndex: start,
    ...(queueIds ? { queueIds } : {}),
    hosted: false,
    restored: false,
    playing: true,
    loading: isInHost(),
    position: 0,
    at: performance.now(),
    duration: lengthOf(tracks[start]),
    preview: !useAppleMusic.getState().signedIn,
    shuffle: shuffled,
    repeat: was?.repeat ?? 'off',
    volume: was?.volume ?? (isInHost() ? null : PREVIEW_VOLUME),
    direction: 1,
  }
  useAppleMusic.setState({ playback: next, unplayed: 0, creatingStation: null })
  savePlayback(next)
}

/** A station or a song on its own (a card): it plays. A song plays from its album, from it. */
export function play(item: AppleMusicItem): void {
  playRequestGen++
  const isStation = item.kind === 'station'
  if (isInHost()) {
    appleMusic({
      action: 'play',
      id: item.id,
      ...(isStation ? { shuffle: false, repeat: 'off' as const } : {}),
    })
    expectPlaying()
    const was = useAppleMusic.getState().playback
    const track: AppleMusicTrack = {
      id: item.id,
      name: item.name,
      artist: item.by,
      album: '',
      albumId: null,
      artistId: null,
      image: item.image,
      color: item.color,
      duration: 0,
      explicit: item.explicit,
      number: null,
    }
    const next: Playback = {
      context: isStation ? { id: item.id, name: item.name, kind: 'station' } : null,
      tracks: [track],
      index: 0,
      queueIndex: 0,
      hosted: true,
      restored: false,
      playing: true,
      loading: true,
      position: 0,
      at: performance.now(),
      duration: 0,
      preview: false,
      shuffle: isStation ? false : (was?.shuffle ?? false),
      repeat: isStation ? 'off' : (was?.repeat ?? 'off'),
      volume: was?.volume ?? null,
      direction: 1,
    }
    useAppleMusic.setState({ playback: next, unplayed: 0, creatingStation: null })
    savePlayback(next)
    return
  }
  const applyPreviewQueue = (mod: typeof import('./preview')) => {
    const queue = mod.previewQueue(item)
    if (queue) {
      playFrom(queue.context, queue.tracks, Math.max(0, queue.index), isStation ? false : undefined)
      if (isStation) showPlayback({ repeat: 'off' })
    }
  }
  if (previewModule) {
    applyPreviewQueue(previewModule)
  } else {
    void loadPreview().then(applyPreviewQueue)
  }
}

export interface StationSeed {
  id: string
  kind: 'song' | 'artist'
  name: string
  by?: string
  image?: string | null
  color?: string
}

export interface CreateStationOptions {
  locale?: string
  starting: string
  started: (name: string) => string
  stationOf: (name: string) => string
  failed: string
}

/** Creates and plays an Apple Music radio station seeded from a song or artist. */
export async function createStation(seed: StationSeed, options: CreateStationOptions): Promise<boolean> {
  if (!signedInOr('station')) return false
  const req = ++playRequestGen
  useAppleMusic.setState({ creatingStation: seed.id })
  showToast(options.starting)
  try {
    const station = await ask({
      ask: 'station',
      id: seed.id,
      ...(options.locale ? { language: options.locale } : {}),
    })
    if (req !== playRequestGen) return false
    const resolved: AppleMusicItem = {
      ...station,
      kind: 'station',
      name: station.name || options.stationOf(seed.name),
      image: station.image ?? seed.image ?? null,
      color: station.color || seed.color || '#2c2c2e',
    }
    useAppleMusic.setState({ creatingStation: null })
    play(resolved)
    showToast(options.started(resolved.name))
    return true
  } catch {
    if (req !== playRequestGen) return false
    useAppleMusic.setState({ creatingStation: null })
    showToast(options.failed)
    return false
  }
}

/** Plays or pauses what's playing. */
export function playOrPause(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback) return
  const now = performance.now()
  if (isInHost()) {
    if (!playback.playing && playback.restored) {
      sendResumeRestored(playback)
      expectPlaying()
    } else {
      appleMusic({ action: playback.playing ? 'pause' : 'play' })
      if (playback.playing) stopExpecting()
      else expectPlaying()
    }
  }
  showPlayback({
    playing: !playback.playing,
    loading: isInHost() && !playback.playing,
    restored: playback.playing ? playback.restored : false,
    position: positionOf(playback, now),
    at: now,
  })
}

/** The next song, or the one before (within a song's first seconds; later, its start). In the preview, the
 * app's own choice (a shuffle, any other song; past the last, the first again only on repeat). */
export function skip(direction: 1 | -1): boolean {
  const playback = useAppleMusic.getState().playback
  if (!playback) return false
  const now = performance.now()
  if (isInHost()) {
    lastSkip = { direction, at: now }
    if (playback.restored) {
      const nextTrack = direction === 1 ? playback.tracks[playback.index + 1] : undefined
      const targetIndex = Math.max(0, (playback.queueIndex ?? playback.index) + direction)
      sendResumeRestored(playback, { index: targetIndex, songId: nextTrack?.id, position: 0 })
      expectPlaying()
      showPlayback({
        playing: true,
        loading: true,
        restored: false,
        queueIndex: targetIndex,
        ...(nextTrack ? { index: playback.index + 1, duration: lengthOf(nextTrack) } : {}),
        position: 0,
        at: now,
        direction,
      })
      return true
    }
    appleMusic({ action: direction === 1 ? 'next' : 'previous' })
    // Waiting for the next song: its time held, its bar breathing.
    if (playback.playing) showPlayback({ loading: true, position: positionOf(playback, now), at: now })
    return true
  }
  if (direction === -1 && positionOf(playback, now) > 3) {
    showPlayback({ position: 0, at: now, restored: false })
    return true
  }
  const count = playback.tracks.length
  let index = playback.index + direction
  if (playback.shuffle && direction === 1 && count > 1) {
    index = (playback.index + 1 + Math.floor(Math.random() * (count - 1))) % count
  }
  if (index >= count) {
    if (playback.repeat === 'off') {
      showPlayback({ index: 0, queueIndex: 0, playing: false, restored: false, position: 0, at: now })
      return true
    }
    index = 0
  }
  const next = Math.max(0, index)
  showPlayback({
    index: next,
    queueIndex: next,
    restored: false,
    position: 0,
    at: now,
    direction,
    duration: lengthOf(playback.tracks[next]),
  })
  return true
}

/** A song of Up Next pressed (`offset` songs on): it plays, from where it is. */
export function jumpTo(offset: number): void {
  const playback = useAppleMusic.getState().playback
  if (!playback || playback.tracks.length === 0) return
  const target =
    !playback.hosted && playback.repeat === 'all'
      ? (playback.index + offset) % playback.tracks.length
      : playback.index + offset
  const song = playback.tracks[target]
  if (!song) return
  const now = performance.now()
  if (isInHost()) {
    if (playback.restored) {
      sendResumeRestored(playback, {
        index: (playback.queueIndex ?? playback.index) + offset,
        songId: song.id,
        position: 0,
      })
      expectPlaying()
    } else {
      appleMusic({ action: 'jump', offset })
    }
  }
  showPlayback({
    playing: true,
    loading: isInHost(),
    restored: false,
    index: target,
    queueIndex: playback.hosted ? (playback.queueIndex ?? playback.index) + offset : target,
    position: 0,
    at: now,
    direction: 1,
    duration: lengthOf(song),
  })
}

/** How long Apple Music has to say it plays what was asked for, before the app says it couldn't. */
const PLAY_WAIT = 10000
let playWait: ReturnType<typeof setTimeout> | undefined
/** Playing was asked for, and Apple Music hasn't said it plays yet (what it says meanwhile, that nothing or
 * nothing new plays, is on its way there: not shown). */
let awaitingPlay = false

/** Playing asked for: unless Apple Music says it plays by `PLAY_WAIT`, the app stops showing it playing (and
 * says it couldn't). */
function expectPlaying(): void {
  clearTimeout(playWait)
  awaitingPlay = true
  playWait = setTimeout(() => {
    awaitingPlay = false
    const playback = useAppleMusic.getState().playback
    if (!playback) return
    const now = performance.now()
    useAppleMusic.setState({
      playback: { ...playback, playing: false, loading: false, position: positionOf(playback, now), at: now },
      unplayed: useAppleMusic.getState().unplayed + 1,
    })
  }, PLAY_WAIT)
}

/** Paused: no play is awaited any more. */
function stopExpecting(): void {
  clearTimeout(playWait)
  awaitingPlay = false
}

/** The preview's volume to start with. */
const PREVIEW_VOLUME = 0.8
let volumeSent = 0

/** The player's volume (0 to 1), as it's dragged: shown at once, sent a few times a second (and the last one
 * always). Cancels any active game-pause fade so the user's volume takes over immediately. */
export function setVolume(share: number, done = false): void {
  stopFade('appleMusic')
  const volume = Math.min(1, Math.max(0, share))
  showPlayback({ volume }, done)
  if (!isInHost()) return
  const now = performance.now()
  if (!done && now - volumeSent < 120) return
  volumeSent = now
  appleMusic({ action: 'volume', percent: Math.round(volume * 100) })
}

/** The last skip pressed (for the way the cover slides when Apple Music says the song changed). */
let lastSkip: { direction: 1 | -1; at: number } | null = null

export function seek(seconds: number): void {
  const playback = useAppleMusic.getState().playback
  if (isInHost() && !playback?.restored) appleMusic({ action: 'seek', seconds: Math.max(0, seconds) })
  showPlayback({ position: Math.max(0, seconds), at: performance.now() })
}

export function toggleShuffle(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback) return
  if (isInHost() && !playback.restored) appleMusic({ action: 'shuffle', on: !playback.shuffle })
  showPlayback({ shuffle: !playback.shuffle })
}

/** Off, all, the one song: Apple's order. */
export function cycleRepeat(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback) return
  const repeat: Repeat = playback.repeat === 'off' ? 'all' : playback.repeat === 'all' ? 'one' : 'off'
  if (isInHost() && !playback.restored) appleMusic({ action: 'repeat', mode: repeat })
  showPlayback({ repeat })
}

/** The end of a preview song: the next, or the same again on repeat one. */
function songEnded(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback) return
  if (playback.repeat === 'one') showPlayback({ position: 0, at: performance.now() })
  else skip(1)
}

/** What Apple Music plays (`appleMusicPlayback`): the app follows it. */
export function receivePlayback(playback: AppleMusicPlayback | null): void {
  // On the way to playing what was asked for: what's said meanwhile isn't where it's going.
  if (awaitingPlay && !playback?.playing) return
  if (!playback?.track) {
    stopExpecting()
    // Keep a remembered paused track waiting in the mini player when a fresh WebView reports an empty queue.
    if (useAppleMusic.getState().playback?.restored) return
    useAppleMusic.setState({ playback: null, nowPlaying: false })
    return
  }
  const was = useAppleMusic.getState().playback
  const before = currentTrack(was)
  const now = performance.now()
  // The cover slides the way the song changed: back if Back was pressed a moment ago, forward otherwise.
  const backwards = lastSkip?.direction === -1 && now - lastSkip.at < 4000
  const direction: 1 | -1 = before?.id === playback.track.id ? (was?.direction ?? 1) : backwards ? -1 : 1
  if (before?.id !== playback.track.id) lastSkip = null
  if (playback.playing) stopExpecting()
  const { favorites } = useAppleMusic.getState()
  const favorite = playback.track.favorite
  // While fading out/in with the game menu, keep the user's chosen volume so intermediate fade steps echoed
  // back by MusicKit never step the volume down.
  const volume = isFading('appleMusic', now) && was?.volume != null ? was.volume : playback.volume
  const next: Playback = {
    context: playback.context,
    tracks: [playback.track, ...playback.next],
    index: 0,
    queueIndex: playback.queueIndex ?? was?.queueIndex ?? 0,
    ...(was?.queueIds && !playback.context ? { queueIds: was.queueIds } : {}),
    hosted: true,
    restored: false,
    playing: playback.playing,
    loading: playback.loading ?? false,
    position: playback.position,
    at: now,
    duration: playback.duration || playback.track.duration,
    preview: playback.preview,
    shuffle: playback.shuffle,
    repeat: playback.repeat,
    volume,
    direction,
  }
  useAppleMusic.setState({
    playback: next,
    ...(playback.playing ? { unplayed: 0 } : {}),
    // What Apple Music says of the song's favourite is the latest (not said: what was known stays).
    favorites: favorite == null ? favorites : { ...favorites, [playback.track.id]: favorite },
  })
  savePlayback(next, now)
}

/** Consumes a pending unplayed-playback notice once so returning to Music never replays stale errors. */
export function consumeUnplayed(): boolean {
  if (useAppleMusic.getState().unplayed <= 0) return false
  useAppleMusic.setState({ unplayed: 0 })
  return true
}

let toastId = 0
let toastTimer: ReturnType<typeof setTimeout> | undefined

export function showToast(text: string): void {
  clearTimeout(toastTimer)
  useAppleMusic.setState({ toast: { text, id: ++toastId } })
  toastTimer = setTimeout(() => useAppleMusic.setState({ toast: null }), 2600)
}

export function clearToast(): void {
  clearTimeout(toastTimer)
  if (useAppleMusic.getState().toast) useAppleMusic.setState({ toast: null })
}

/** Whether a song is a favourite: as changed here, else as Apple Music said. */
export function useFavorite(track: AppleMusicTrack): boolean {
  return useAppleMusic((state) => state.favorites[track.id] ?? track.favorite ?? false)
}

/** Favourites a song (or not), saying so. */
export function toggleFavorite(track: AppleMusicTrack, favorite: boolean, words: { on: string; off: string }): void {
  if (!signedInOr('favorite')) return
  if (isInHost()) appleMusic({ action: 'favorite', id: track.id, on: !favorite })
  useAppleMusic.setState({ favorites: { ...useAppleMusic.getState().favorites, [track.id]: !favorite } })
  showToast(favorite ? words.off : words.on)
}

/** Whether an album, playlist or song is in the Library (added in this session; the Library's own are). */
export function useAdded(id: string): boolean {
  return useAppleMusic((state) => id.startsWith('library-') || (state.added[id] ?? false))
}

/** Adds an album, playlist or song to the Library, saying so. */
export function addToLibrary(id: string, words: { added: string }): void {
  if (!signedInOr('library')) return
  if (isInHost()) appleMusic({ action: 'add', id })
  useAppleMusic.setState({ added: { ...useAppleMusic.getState().added, [id]: true } })
  showToast(words.added)
}

/** What Apple Music plays, as the Dashboard's Now Playing takes music, and its cover; `null` while nothing
 * does. */
export function useAppleMusicSource(): { source: MediaSource; artwork: string | null } | null {
  const display = useAppleMusic(
    useShallow((state) => {
      const playback = state.playback
      const track = currentTrack(playback)
      if (!playback || !track) return null
      return {
        title: track.name,
        artist: track.artist,
        album: track.album,
        artwork: track.image,
        playing: playback.playing,
        duration: playback.duration,
        shuffle: playback.shuffle,
        repeat: playback.repeat,
      }
    }),
  )
  return useMemo(() => {
    if (!display) return null
    return {
      source: {
        id: 'westplay-apple-music',
        service: 'appleMusic',
        title: display.title,
        artist: display.artist,
        album: display.album,
        artwork: null,
        status: display.playing ? 'playing' : 'paused',
        positionMs: 0,
        positionAt: 0,
        durationMs: display.duration * 1000,
        controls: { playPause: true, next: true, previous: true, shuffle: true, repeat: true },
        shuffle: display.shuffle,
        repeat: display.repeat === 'one' ? 'track' : display.repeat === 'all' ? 'list' : 'off',
      },
      artwork: display.artwork,
    }
  }, [display])
}

/** Whether Apple Music plays now. */
export function playingNow(): boolean {
  return Boolean(useAppleMusic.getState().playback?.playing)
}

/** Pauses what plays (the game paused, tabbed out of, its electrics off). */
export function pauseNow(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback?.playing) return
  const now = performance.now()
  if (isInHost()) {
    appleMusic({ action: 'pause' })
    stopExpecting()
  }
  showPlayback({ playing: false, position: positionOf(playback, now), at: now })
}

/** Plays on what was paused (back in the game). */
export function resumeNow(): void {
  const playback = useAppleMusic.getState().playback
  if (!playback || playback.playing) return
  const now = performance.now()
  if (isInHost()) {
    if (playback.restored) sendResumeRestored(playback)
    else appleMusic({ action: 'play' })
    expectPlaying()
  }
  showPlayback({ playing: true, loading: isInHost(), restored: false, at: now })
}

/** The time (`performance.now()`), again every quarter second while `running`: for a song's time. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(timer)
  }, [running])
  return now
}

/** Periodically saves playback position while playing so an unexpected restart resumes from the same place. */
export function useRememberPlayback(): void {
  const playing = useAppleMusic((state) => state.playback?.playing ?? false)
  useEffect(() => {
    if (!playing) return
    const timer = setInterval(() => {
      const playback = useAppleMusic.getState().playback
      if (playback?.playing) savePlayback(playback)
    }, 5000)
    return () => clearInterval(timer)
  }, [playing])
}

/** While the app is open: Apple Music's web player runs (hidden, under the page) and says whether it's signed
 * in. */
export function useWebPlayer(): void {
  useEffect(() => {
    if (isInHost()) appleMusic({ action: 'start' })
  }, [])
}

/** While the app is open in a plain browser: the preview's songs end by themselves, the next one starting. */
export function useSongsEnd(): void {
  const playing = useAppleMusic((state) => state.playback?.playing ?? false)
  useEffect(() => {
    if (!playing || isInHost()) return
    const timer = setInterval(() => {
      const playback = useAppleMusic.getState().playback
      if (playback && positionOf(playback) >= playback.duration) songEnded()
    }, 400)
    return () => clearInterval(timer)
  }, [playing])
}

/** Release session data while keeping login, preferences, and the last song waiting paused in the mini player. */
export function releaseResource(): void {
  playRequestGen++
  asking.dispose()
  stopExpecting()
  clearTimeout(toastTimer)
  const before = useAppleMusic.getState()
  const now = performance.now()
  const keptPlayback: Playback | null = before.playback
    ? {
        ...before.playback,
        playing: false,
        loading: false,
        restored: true,
        position: positionOf(before.playback, now),
        at: now,
      }
    : null
  if (keptPlayback) savePlayback(keptPlayback, now)
  const kept = {
    signedIn: before.signedIn,
    avatar: before.avatar,
    libraryLooks: before.libraryLooks,
    playback: keptPlayback,
  }
  useAppleMusic.setState({ ...useAppleMusic.getInitialState(), ...kept })
}
