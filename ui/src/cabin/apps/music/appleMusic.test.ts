import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { strings as en_us } from '../../state/strings/en_us'
import { fadeOutAndPause, playAndFadeIn, stopFade } from '../fade'
import { appleMusicPlayer } from '../media/players'
import {
  type AppleMusicItem,
  type AppleMusicTrack,
  clearSavedPlayback,
  clearToast,
  consumeUnplayed,
  createStation,
  cycleRepeat,
  jumpTo,
  LAST_PLAYED_KEY,
  loadPreview,
  playFrom,
  playOrPause,
  readSavedPlayback,
  receiveAnswer,
  receivePlayback,
  releaseResource,
  savePlayback,
  seek,
  showToast,
  signOut,
  upNextTracks,
  useAppleMusic,
} from './appleMusic'

function makeTrack(n: number): AppleMusicTrack {
  return {
    id: `songs:${n}`,
    name: `Song ${n}`,
    artist: 'Artist',
    album: 'Album',
    albumId: 'albums:1',
    artistId: 'artists:1',
    image: null,
    color: '#1f4e8c',
    duration: 200,
    explicit: false,
    number: n,
  }
}

const PLAYLIST: AppleMusicItem = {
  id: 'playlists:pl.1',
  kind: 'playlist',
  name: 'Road Mix',
  by: 'Apple Music',
  note: '',
  image: null,
  wide: null,
  color: '#28307a',
  explicit: false,
  live: false,
}

function makeMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key: string) => data.get(key) ?? null,
    key: (index: number) => [...data.keys()][index] ?? null,
    removeItem: (key: string) => {
      data.delete(key)
    },
    setItem: (key: string, value: string) => {
      data.set(key, value)
    },
  }
}

describe('Apple Music persistence & Repeat Up Next', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage())
    clearSavedPlayback()
    useAppleMusic.setState({
      ...useAppleMusic.getInitialState(),
      playback: null,
      signedIn: false,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('remembers the last played song and restores it paused at the same place in the same playlist', () => {
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)]
    playFrom(PLAYLIST, tracks, 2, false)
    seek(48.5)
    savePlayback(useAppleMusic.getState().playback)

    expect(localStorage.getItem(LAST_PLAYED_KEY)).not.toBeNull()

    const restored = readSavedPlayback(1000)
    expect(restored).not.toBeNull()
    expect(restored!.playing).toBe(false)
    expect(restored!.restored).toBe(true)
    expect(restored!.context).toEqual({ id: 'playlists:pl.1', name: 'Road Mix', kind: 'playlist' })
    expect(restored!.index).toBe(2)
    expect(restored!.queueIndex).toBe(2)
    expect(restored!.tracks[restored!.index].id).toBe('songs:3')
    expect(restored!.position).toBeCloseTo(48.5, 1)

    // Hydrate into store and press Play: resumes from the exact same place in the same playlist.
    useAppleMusic.setState({ playback: restored })
    playOrPause()
    const resumed = useAppleMusic.getState().playback!
    expect(resumed.playing).toBe(true)
    expect(resumed.restored).toBe(false)
    expect(resumed.index).toBe(2)
    expect(resumed.position).toBeCloseTo(48.5, 1)
    expect(resumed.context?.id).toBe('playlists:pl.1')
  })

  it('keeps a restored paused song when a freshly booted WebView sends null playback', () => {
    const tracks = [makeTrack(1), makeTrack(2)]
    playFrom(PLAYLIST, tracks, 1, false)
    const restored = readSavedPlayback(2000)
    useAppleMusic.setState({ playback: restored })

    receivePlayback(null)
    expect(useAppleMusic.getState().playback?.tracks[1].id).toBe('songs:2')
    expect(useAppleMusic.getState().playback?.restored).toBe(true)
  })

  it('keeps the song waiting paused in the mini player across idle resource release', () => {
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3)]
    playFrom(PLAYLIST, tracks, 1, false)
    seek(33)

    releaseResource()
    const after = useAppleMusic.getState().playback
    expect(after).not.toBeNull()
    expect(after!.playing).toBe(false)
    expect(after!.restored).toBe(true)
    expect(after!.tracks[after!.index].id).toBe('songs:2')
    expect(after!.position).toBeGreaterThanOrEqual(33)
  })

  it('wraps Up Next past the last song with the first songs again on Repeat All', () => {
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)]
    playFrom(PLAYLIST, tracks, 2, false)

    // Repeat off: only Song 4 remains.
    expect(upNextTracks(useAppleMusic.getState().playback!).map((e) => e.track.id)).toEqual(['songs:4'])

    // Turn Repeat All on: Song 4, then wraps to Song 1, Song 2, Song 3.
    cycleRepeat()
    expect(useAppleMusic.getState().playback!.repeat).toBe('all')
    const wrapped = upNextTracks(useAppleMusic.getState().playback!)
    expect(wrapped.map((e) => [e.track.id, e.offset])).toEqual([
      ['songs:4', 1],
      ['songs:1', 2],
      ['songs:2', 3],
      ['songs:3', 4],
    ])

    // On the last song (Song 4), Up Next starts immediately with Song 1, Song 2, Song 3, Song 4.
    jumpTo(1)
    expect(useAppleMusic.getState().playback!.index).toBe(3)
    expect(upNextTracks(useAppleMusic.getState().playback!).map((e) => e.track.id)).toEqual([
      'songs:1',
      'songs:2',
      'songs:3',
      'songs:4',
    ])

    // Jumping into a wrapped song selects it cleanly via modulo wrapping.
    jumpTo(2)
    expect(useAppleMusic.getState().playback!.index).toBe(1)
    expect(useAppleMusic.getState().playback!.tracks[1].id).toBe('songs:2')
  })

  it('does not double-wrap hosted playback queues already wrapped by apple_music.js', () => {
    const hostPlayback = {
      context: { id: 'playlists:pl.1', name: 'Road Mix', kind: 'playlist' as const },
      tracks: [makeTrack(4), makeTrack(1), makeTrack(2), makeTrack(3)],
      index: 0,
      queueIndex: 3,
      hosted: true,
      playing: true,
      loading: false,
      position: 10,
      at: 0,
      duration: 200,
      preview: false,
      shuffle: false,
      repeat: 'all' as const,
      volume: 0.8,
      direction: 1 as const,
    }
    expect(upNextTracks(hostPlayback).map((e) => [e.track.id, e.offset])).toEqual([
      ['songs:1', 1],
      ['songs:2', 2],
      ['songs:3', 3],
    ])
  })

  it('wraps a restored hosted queue when Repeat All is toggled while paused', () => {
    const restoredHosted = {
      context: { id: 'playlists:pl.1', name: 'Road Mix', kind: 'playlist' as const },
      tracks: [makeTrack(1), makeTrack(2), makeTrack(3)],
      index: 0,
      queueIndex: 0,
      hosted: true,
      restored: true,
      playing: false,
      loading: false,
      position: 20,
      at: 0,
      duration: 200,
      preview: false,
      shuffle: false,
      repeat: 'all' as const,
      volume: 0.8,
      direction: 1 as const,
    }
    expect(upNextTracks(restoredHosted).map((e) => e.track.id)).toEqual(['songs:2', 'songs:3', 'songs:1'])
  })

  it('writes localStorage only when the playback snapshot actually changes', () => {
    const writes: string[] = []
    const base = makeMemoryStorage()
    vi.stubGlobal('localStorage', {
      ...base,
      setItem: (key: string, value: string) => {
        writes.push(value)
        base.setItem(key, value)
      },
    })
    clearSavedPlayback()
    const tracks = [makeTrack(1), makeTrack(2)]
    playFrom(PLAYLIST, tracks, 0, false)
    const countAfterPlay = writes.length
    const pb = { ...useAppleMusic.getState().playback!, playing: false, position: 12.0 }
    savePlayback(pb, 5000)
    savePlayback(pb, 6000)
    savePlayback(pb, 7000)
    expect(writes.length).toBe(countAfterPlay + 1)
  })

  it('forgets last-played and cancels pending play errors on sign-out or account switch', () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', {
        chrome: { webview: { postMessage: vi.fn() } },
      })
      useAppleMusic.setState({ signedIn: true, avatar: 'https://is1-ssl.mzstatic.com/a.jpg', unplayed: 0 })
      const tracks = [makeTrack(1), makeTrack(2)]
      playFrom(PLAYLIST, tracks, 0, false)
      expect(localStorage.getItem(LAST_PLAYED_KEY)).not.toBeNull()

      signOut()
      expect(localStorage.getItem(LAST_PLAYED_KEY)).toBeNull()
      expect(useAppleMusic.getState().playback).toBeNull()

      // Even after PLAY_WAIT (10s), no stale "couldn't play" error fires.
      vi.advanceTimersByTime(12000)
      expect(useAppleMusic.getState().unplayed).toBe(0)

      // Switching to another account also forgets the previous account's saved song.
      useAppleMusic.setState({ signedIn: true, avatar: 'https://is1-ssl.mzstatic.com/account-a.jpg' })
      playFrom(PLAYLIST, tracks, 1, false)
      expect(localStorage.getItem(LAST_PLAYED_KEY)).not.toBeNull()
      useAppleMusic.setState({ avatar: 'https://is1-ssl.mzstatic.com/account-b.jpg' })
      expect(localStorage.getItem(LAST_PLAYED_KEY)).toBeNull()
      expect(useAppleMusic.getState().playback).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores intermediate fade volume echoes from MusicKit so quick menu toggles keep full volume', () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('window', { chrome: { webview: { postMessage: vi.fn() } } })
      const tracks = [makeTrack(1), makeTrack(2)]
      playFrom(PLAYLIST, tracks, 0, false)
      useAppleMusic.setState({
        playback: { ...useAppleMusic.getState().playback!, volume: 0.8, playing: true, loading: false },
      })
      fadeOutAndPause(appleMusicPlayer)
      vi.advanceTimersByTime(150)

      // Simulate MusicKit echoing an intermediate fade volume (0.45) back to receivePlayback.
      receivePlayback({
        track: tracks[0],
        context: { id: PLAYLIST.id, name: PLAYLIST.name, kind: 'playlist' },
        playing: true,
        loading: false,
        position: 5,
        duration: 200,
        preview: false,
        shuffle: false,
        repeat: 'off',
        volume: 0.45,
        queueIndex: 0,
        next: [tracks[1]],
      })
      expect(useAppleMusic.getState().playback?.volume).toBe(0.8)

      playAndFadeIn(appleMusicPlayer)
      vi.advanceTimersByTime(400)
      expect(useAppleMusic.getState().playback?.volume).toBe(0.8)
    } finally {
      stopFade('apple music')
      vi.useRealTimers()
    }
  })

  it('consumes unplayed notices once and clears them when playback succeeds or toast is cleared', () => {
    useAppleMusic.setState({ unplayed: 1 })
    expect(consumeUnplayed()).toBe(true)
    expect(useAppleMusic.getState().unplayed).toBe(0)
    // Subsequent remounts see 0 and never re-flash the stale error toast.
    expect(consumeUnplayed()).toBe(false)

    // Confirmed playback also clears any pending unplayed notice.
    const tracks = [makeTrack(1), makeTrack(2)]
    useAppleMusic.setState({ unplayed: 2 })
    receivePlayback({
      track: tracks[0],
      context: { id: PLAYLIST.id, name: PLAYLIST.name, kind: 'playlist' },
      playing: true,
      loading: false,
      position: 1,
      duration: 200,
      preview: false,
      shuffle: false,
      repeat: 'off',
      volume: 0.8,
      queueIndex: 0,
      next: [tracks[1]],
    })
    expect(useAppleMusic.getState().unplayed).toBe(0)

    showToast('Apple Music can’t play this right now.')
    expect(useAppleMusic.getState().toast).not.toBeNull()
    clearToast()
    expect(useAppleMusic.getState().toast).toBeNull()
  })

  it('formats English album/playlist duration with singular "1 minute" after hours', () => {
    expect(en_us.appleMusic.length(12, 3660)).toBe('12 songs, 1 hour 1 minute')
    expect(en_us.appleMusic.length(1, 3600)).toBe('1 song, 1 hour')
    expect(en_us.appleMusic.length(20, 7320)).toBe('20 songs, 2 hours 2 minutes')
    expect(en_us.appleMusic.length(1, 60)).toBe('1 song, 1 minute')
  })
})

describe('Apple Music Create Station (songs & artists)', () => {
  const stationWords = {
    locale: 'en-US',
    starting: en_us.appleMusic.creatingStation,
    started: en_us.appleMusic.stationStarted,
    stationOf: en_us.appleMusic.stationOf,
    failed: en_us.appleMusic.cantCreateStation,
  }

  beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage())
    clearSavedPlayback()
    useAppleMusic.setState({
      ...useAppleMusic.getInitialState(),
      playback: null,
      signedIn: false,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('prompts to sign in when creating a station while signed out', async () => {
    const postMessage = vi.fn()
    vi.stubGlobal('window', { chrome: { webview: { postMessage } } })

    const ok = await createStation({ id: 'songs:110', kind: 'song', name: 'Blue Hour', by: 'Mira Vale' }, stationWords)
    expect(ok).toBe(false)
    expect(useAppleMusic.getState().prompt).toBe('station')
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('creates and plays song and artist stations in preview mode, resetting shuffle and repeat', async () => {
    await loadPreview()
    vi.useFakeTimers()
    try {
      useAppleMusic.setState({ signedIn: true })
      // Start with shuffle + repeat one active on a playlist.
      playFrom(PLAYLIST, [makeTrack(1), makeTrack(2)], 0, true)
      cycleRepeat()
      cycleRepeat()
      expect(useAppleMusic.getState().playback?.repeat).toBe('one')

      // Song station in preview.
      const songPending = createStation(
        { id: 'songs:110', kind: 'song', name: 'Blue Hour', by: 'Mira Vale' },
        stationWords,
      )
      expect(useAppleMusic.getState().creatingStation).toBe('songs:110')
      await vi.advanceTimersByTimeAsync(400)
      expect(await songPending).toBe(true)

      const songPb = useAppleMusic.getState().playback!
      expect(useAppleMusic.getState().creatingStation).toBeNull()
      expect(songPb.context?.kind).toBe('station')
      expect(songPb.context?.name).toBe('Blue Hour Station')
      expect(songPb.tracks[0].id).toBe('songs:110')
      expect(songPb.shuffle).toBe(false)
      expect(songPb.repeat).toBe('off')

      // Artist station in preview.
      const artistPending = createStation({ id: 'artists:2', kind: 'artist', name: 'Diesel Hearts' }, stationWords)
      await vi.advanceTimersByTimeAsync(400)
      expect(await artistPending).toBe(true)

      const artistPb = useAppleMusic.getState().playback!
      expect(artistPb.context?.kind).toBe('station')
      expect(artistPb.context?.name).toBe('Diesel Hearts Station')
      expect(artistPb.tracks[0].artistId).toBe('artists:2')
      expect(artistPb.shuffle).toBe(false)
      expect(artistPb.repeat).toBe('off')
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks the host for a song/artist station, plays it on success, and handles failure cleanly', async () => {
    const sent: unknown[] = []
    vi.stubGlobal('window', {
      chrome: { webview: { postMessage: (msg: unknown) => sent.push(msg) } },
    })
    useAppleMusic.setState({ signedIn: true })

    // Success path (artist station).
    const pending = createStation({ id: 'artists:900', kind: 'artist', name: 'Tarkan', color: '#445566' }, stationWords)
    const askMsg = sent.at(-1) as {
      type: string
      command: { action: string; id: number; question: { ask: string; id: string; language?: string } }
    }
    expect(askMsg.type).toBe('appleMusic')
    expect(askMsg.command.action).toBe('ask')
    expect(askMsg.command.question).toEqual({ ask: 'station', id: 'artists:900', language: 'en-US' })

    receiveAnswer({
      id: askMsg.command.id,
      station: {
        id: 'stations:ra.a-900',
        kind: 'station',
        name: 'Tarkan Station',
        by: '',
        note: '',
        image: null,
        wide: null,
        color: '#445566',
        explicit: false,
        live: false,
      },
    })
    expect(await pending).toBe(true)

    const playMsg = sent.at(-1) as { type: string; command: Record<string, unknown> }
    expect(playMsg).toEqual({
      type: 'appleMusic',
      command: { action: 'play', id: 'stations:ra.a-900', shuffle: false, repeat: 'off' },
    })
    expect(useAppleMusic.getState().playback?.context).toEqual({
      id: 'stations:ra.a-900',
      name: 'Tarkan Station',
      kind: 'station',
    })
    expect(useAppleMusic.getState().toast?.text).toBe('Playing Tarkan Station')

    // Failure path: existing playback stays untouched and failure toast shows immediately.
    const failedPending = createStation(
      { id: 'library-songs:i.uploaded', kind: 'song', name: 'Local Demo' },
      stationWords,
    )
    const failAsk = sent.at(-1) as { command: { id: number } }
    receiveAnswer({ id: failAsk.command.id, failed: true })
    expect(await failedPending).toBe(false)
    expect(useAppleMusic.getState().creatingStation).toBeNull()
    expect(useAppleMusic.getState().playback?.context?.id).toBe('stations:ra.a-900')
    expect(useAppleMusic.getState().toast?.text).toBe(en_us.appleMusic.cantCreateStation)
  })

  it('ignores a stale station answer if the user started playing something else in the meantime', async () => {
    const sent: unknown[] = []
    vi.stubGlobal('window', {
      chrome: { webview: { postMessage: (msg: unknown) => sent.push(msg) } },
    })
    useAppleMusic.setState({ signedIn: true })

    const pending = createStation({ id: 'songs:555', kind: 'song', name: 'Old Seed' }, stationWords)
    const askMsg = sent.at(-1) as { command: { id: number } }

    // User immediately plays a playlist before the station resolves.
    playFrom(PLAYLIST, [makeTrack(1), makeTrack(2)], 0, false)
    const sentBeforeAnswer = sent.length

    receiveAnswer({
      id: askMsg.command.id,
      station: {
        id: 'stations:ra.q-555',
        kind: 'station',
        name: 'Old Seed Station',
        by: '',
        note: '',
        image: null,
        wide: null,
        color: '#2c2c2e',
        explicit: false,
        live: false,
      },
    })
    expect(await pending).toBe(false)
    expect(sent.length).toBe(sentBeforeAnswer)
    expect(useAppleMusic.getState().playback?.context?.id).toBe(PLAYLIST.id)
  })
})
