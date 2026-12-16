import { type CSSProperties, type PointerEvent, useRef, useState } from 'react'
import { useLook } from '../../state/hooks'
import { useCabin } from '../../state/store'
import { useText } from '../../state/text'
import {
  addToLibrary,
  type AppleMusicTrack,
  createStation,
  currentTrack,
  cycleRepeat,
  jumpTo,
  openAlbum,
  openArtist,
  type Playback,
  playOrPause,
  positionOf,
  seek,
  setVolume,
  signIn,
  skip,
  toggleFavorite,
  toggleShuffle,
  upNextTracks,
  useAdded,
  useAppleMusic,
  useAsked,
  useFavorite,
  useNow,
} from './appleMusic'
import { LyricsLines } from '../Lyrics'
import { Crossfade } from './Crossfade'
import {
  CheckGlyph,
  ChevronDownGlyph,
  LyricsGlyph,
  NextGlyph,
  NoteGlyph,
  PauseGlyph,
  PlayGlyph,
  PlusGlyph,
  PreviousGlyph,
  QueueGlyph,
  RadioGlyph,
  RepeatGlyph,
  RepeatOneGlyph,
  ShuffleGlyph,
  SpeakerGlyph,
  StarGlyph,
} from './glyphs'
import { useBackdropLight, useCoverLook, useSidebarWords, wordsClass } from './contrast'
import { clock, stationOptions, trackCover } from './look'
import { ActionMenu, Cover, Explicit, Failed, Loading } from './parts'

/**
 * The mini player: a glass capsule at the foot of the app (over the tab bar, folding into the same row as
 * you scroll). Always shown: with nothing played yet it says Not Playing; with a remembered or active song
 * it shows the cover, names, Play/Pause and Next (Next steps aside when folded). Pressed, Now Playing opens.
 */
export function MiniPlayer({
  folded,
  aside,
  refreshKey,
  style,
}: {
  folded: boolean
  aside: boolean
  refreshKey?: unknown
  style?: CSSProperties
}) {
  const text = useText()
  const { appearance } = useLook()
  const playback = useAppleMusic((state) => state.playback)
  const open = useAppleMusic((state) => state.nowPlaying)
  const away = open || aside
  const now = useNow(Boolean(playback?.playing && !away))
  const track = currentTrack(playback)
  const bar = useRef<HTMLDivElement>(null)
  // Over something light, its words go dark; over something dark, light (smoothly, appleMusic.css).
  const light = useBackdropLight(bar, !away, appearance === 'light', refreshKey)
  const hasTrack = Boolean(playback && track)
  const share = playback && playback.duration > 0 ? positionOf(playback, now) / playback.duration : 0
  return (
    <div
      ref={bar}
      className={`am-mini glass${folded ? ' folded' : ''}${away ? ' away' : ''} ${light ? 'on-light' : 'on-dark'}${!hasTrack ? ' empty' : ''}`}
      style={style}
      role={hasTrack ? 'button' : undefined}
      tabIndex={hasTrack ? 0 : undefined}
      aria-label={hasTrack ? text.appleMusic.nowPlaying : text.notPlaying}
      onClick={hasTrack ? () => useAppleMusic.setState({ nowPlaying: true }) : undefined}
    >
      {track ? (
        <Cover key={track.id} item={trackCover(track)} className="am-mini-cover" />
      ) : (
        <span className="am-mini-cover am-mini-placeholder" aria-hidden>
          <NoteGlyph size={22} />
        </span>
      )}
      <span className="am-mini-text">
        <span className="am-mini-name">{track ? track.name : text.notPlaying}</span>
        {track && (
          <span className="am-mini-by">
            {playback?.preview && <span className="am-badge">{text.appleMusic.preview}</span>}
            {track.artist}
          </span>
        )}
      </span>
      <button
        type="button"
        className="am-mini-button"
        aria-label={playback?.playing ? text.pause : text.play}
        disabled={!hasTrack}
        onClick={(event) => {
          event.stopPropagation()
          playOrPause()
        }}
      >
        {playback?.playing ? <PauseGlyph size={26} /> : <PlayGlyph size={26} />}
      </button>
      {!folded && (
        <button
          type="button"
          className="am-mini-button"
          aria-label={text.appleMusic.next}
          disabled={!hasTrack}
          onClick={(event) => {
            event.stopPropagation()
            skip(1)
          }}
        >
          <NextGlyph size={28} />
        </button>
      )}
      {hasTrack && playback && (
        <span
          className={playback.loading ? 'am-mini-time loading' : 'am-mini-time'}
          style={{ '--share': share } as CSSProperties}
        />
      )}
    </div>
  )
}

/**
 * Now Playing, over the app (it rises from the mini player): iOS 27's clean monochrome layout. Light or dark
 * according to the album cover itself in either cab appearance. Close on top; track info (with bare Favourite)
 * and bare transport controls beside the cover (or Lyrics / Up Next); a thick time bar; volume between its two
 * speakers; and Lyrics & Up Next at its foot (with Shuffle and Repeat inside Up Next).
 */
export function NowPlaying() {
  const text = useText()
  const open = useAppleMusic((state) => state.nowPlaying)
  const showQueue = useAppleMusic((state) => state.queue)
  const showLyrics = useAppleMusic((state) => state.lyrics)
  const playback = useAppleMusic((state) => state.playback)
  const signingIn = useAppleMusic((state) => state.signingIn)
  const albumArt = useCabin((state) => state.albumArt)
  const track = currentTrack(playback)
  const cover = albumArt && track ? track.image : null
  const ink = useCoverLook(cover, track?.color ?? '#2c2c2e')
  useSidebarWords('now', open && playback && track ? wordsClass(ink) : null)
  if (!playback || !track) return null
  const close = () => useAppleMusic.setState({ nowPlaying: false })
  const words = text.appleMusic
  return (
    <div
      className={`am-now ${wordsClass(ink)}${open ? ' open' : ''}`}
      aria-hidden={!open}
      style={{ '--cover': track.color } as CSSProperties}
    >
      <Crossfade value={cover} className="music-backdrop" render={(url) => url && <img src={url} alt="" />} />
      <section className="app-panel music-app am-now-panel" aria-label={words.nowPlaying}>
        <div className="music-layout am-now-layout">
          <div className="music-header">
            <button type="button" className="music-corner glass" aria-label={words.close} onClick={close}>
              <ChevronDownGlyph size={32} />
            </button>
            <NowPlayingMenuButton track={track} shown={open} />
          </div>

          <div className="music-info">
            <div
              key={track.id}
              className={playback.direction === 1 ? 'am-now-text from-right' : 'am-now-text from-left'}
            >
              <div className="am-now-title-row">
                <span className="music-title">
                  {track.name}
                  {track.explicit && <Explicit />}
                </span>
                <FavoriteButton track={track} />
              </div>
              {track.artistId ? (
                <button
                  type="button"
                  className="music-artist am-now-link"
                  onClick={() => {
                    close()
                    openArtist(track.artistId!, track.artist)
                  }}
                >
                  {track.artist}
                </button>
              ) : (
                <span className="music-artist">{track.artist}</span>
              )}
              {track.album &&
                (track.albumId ? (
                  <button
                    type="button"
                    className="music-album am-now-link"
                    onClick={() => {
                      close()
                      openAlbum(track)
                    }}
                  >
                    {track.album}
                  </button>
                ) : (
                  <span className="music-album">{track.album}</span>
                ))}
              {playback.preview && (
                <span className="am-now-preview">
                  <span className="am-badge">{words.preview}</span>
                  <button type="button" className="am-now-link" onClick={signIn} disabled={signingIn}>
                    {signingIn ? words.finishOnPc : words.previewBanner.title}
                  </button>
                </span>
              )}
            </div>

            <div className="music-controls am-bare-controls">
              <button type="button" className="am-bare-btn" aria-label={words.previous} onClick={() => skip(-1)}>
                <PreviousGlyph size={52} />
              </button>
              <button
                type="button"
                className="am-bare-btn primary"
                aria-label={playback.playing ? text.pause : text.play}
                onClick={playOrPause}
              >
                {playback.playing ? <PauseGlyph size={72} /> : <PlayGlyph size={72} />}
              </button>
              <button type="button" className="am-bare-btn" aria-label={words.next} onClick={() => skip(1)}>
                <NextGlyph size={52} />
              </button>
            </div>
          </div>

          {showQueue ? (
            <UpNext playback={playback} />
          ) : showLyrics ? (
            // Keyed apart from the time bar beside it: siblings sharing a key (the song's id, both) weren't told
            // apart, and each song's words stayed on the page under the next's (owner 2026-10-21).
            <Words key={`words:${track.id}`} playback={playback} track={track} active={open} />
          ) : (
            <Crossfade
              value={cover}
              className="music-art"
              render={(url) =>
                url ? (
                  <img src={url} alt="" />
                ) : (
                  <div className="music-art-placeholder am-art-drawn" aria-hidden>
                    <NoteGlyph size={72} />
                  </div>
                )
              }
            />
          )}

          <Progress key={`progress:${track.id}`} playback={playback} active={open} />

          <div className="am-now-bottom">
            {playback.volume !== null && <Volume volume={playback.volume} />}
            <div className="am-now-foot">
              <button
                type="button"
                className={showLyrics ? 'am-foot-btn active' : 'am-foot-btn'}
                aria-label={words.lyrics}
                aria-pressed={showLyrics}
                onClick={() => useAppleMusic.setState({ lyrics: !showLyrics, queue: false })}
              >
                <LyricsGlyph size={32} />
              </button>
              <button
                type="button"
                className={showQueue ? 'am-foot-btn active' : 'am-foot-btn'}
                aria-label={words.upNext}
                aria-pressed={showQueue}
                onClick={() => useAppleMusic.setState({ queue: !showQueue, lyrics: false })}
              >
                <QueueGlyph size={32} />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

/** Now Playing's top-right ••• menu: Create Station (song / artist) and Add to Library. */
function NowPlayingMenuButton({ track, shown }: { track: AppleMusicTrack; shown: boolean }) {
  const text = useText()
  const added = useAdded(track.id)
  const creatingStation = useAppleMusic((state) => state.creatingStation)
  const isSong = track.id.startsWith('songs:') || track.id.startsWith('library-songs:')
  if (!isSong && !track.artistId) return null
  const words = text.appleMusic
  return (
    <ActionMenu
      label={words.more}
      buttonClass="music-corner glass"
      popoverClass="am-now-popover"
      glyphSize={30}
      hostSelector=".am-now"
      flipBelow={0}
      gap={10}
      shown={shown}
    >
      {(close) => (
        <>
          {isSong && (
            <button
              type="button"
              role="menuitem"
              className="am-menu-item"
              disabled={creatingStation === track.id}
              onClick={() => {
                close()
                void createStation(
                  {
                    id: track.id,
                    kind: 'song',
                    name: track.name,
                    by: track.artist,
                    image: track.image,
                    color: track.color,
                  },
                  stationOptions(text),
                )
              }}
            >
              <span className="am-menu-glyph">
                <RadioGlyph size={26} />
              </span>
              <span>{words.createStation}</span>
            </button>
          )}
          {isSong && track.artistId && <hr />}
          {track.artistId && (
            <button
              type="button"
              role="menuitem"
              className="am-menu-item"
              disabled={creatingStation === track.artistId}
              onClick={() => {
                close()
                void createStation(
                  {
                    id: track.artistId!,
                    kind: 'artist',
                    name: track.artist,
                    image: track.image,
                    color: track.color,
                  },
                  stationOptions(text),
                )
              }}
            >
              <span className="am-menu-glyph">
                <RadioGlyph size={26} />
              </span>
              <span>{words.createArtistStation}</span>
            </button>
          )}
          {isSong && (
            <>
              <hr />
              <button
                type="button"
                role="menuitem"
                className="am-menu-item"
                disabled={added}
                onClick={() => {
                  close()
                  addToLibrary(track.id, { added: words.added })
                }}
              >
                <span className="am-menu-glyph">{added ? <CheckGlyph size={26} /> : <PlusGlyph size={26} />}</span>
                <span>{words.addToLibrary}</span>
              </button>
            </>
          )}
        </>
      )}
    </ActionMenu>
  )
}

/** Favourite: bare star beside the track title, filled once the song is one. */
function FavoriteButton({ track }: { track: AppleMusicTrack }) {
  const text = useText()
  const favorite = useFavorite(track)
  return (
    <button
      type="button"
      className={favorite ? 'am-fav-btn active' : 'am-fav-btn'}
      aria-label={text.appleMusic.favorite}
      aria-pressed={favorite}
      onClick={() =>
        toggleFavorite(track, favorite, { on: text.appleMusic.favorited, off: text.appleMusic.unfavorited })
      }
    >
      <StarGlyph size={30} on={favorite} />
    </button>
  )
}

/** A bar to drag (the song's time, the volume): where the pointer is along it, 0 to 1. */
function shareAt(bar: HTMLElement, event: PointerEvent): number {
  const box = bar.getBoundingClientRect()
  return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width))
}

/** The player's volume: the bar between its two speakers (quiet speaker on the left, loud speaker on the right). */
function Volume({ volume }: { volume: number }) {
  const text = useText()
  const bar = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const before = useRef(volume || 0.5)
  return (
    <div className="am-volume">
      <button
        type="button"
        className="am-vol-speaker"
        aria-label={volume === 0 ? text.appleMusic.unmute : text.appleMusic.mute}
        onClick={() => {
          if (volume > 0) before.current = volume
          setVolume(volume > 0 ? 0 : before.current, true)
        }}
      >
        <SpeakerGlyph size={26} volume={volume} quiet />
      </button>
      <div
        ref={bar}
        className={dragging ? 'am-slider am-vol-slider dragging' : 'am-slider am-vol-slider'}
        role="slider"
        aria-label={text.appleMusic.volume}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(volume * 100)}
        style={{ '--share': volume } as CSSProperties}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDragging(true)
          setVolume(shareAt(bar.current!, event))
        }}
        onPointerMove={(event) => {
          if (dragging) setVolume(shareAt(bar.current!, event))
        }}
        onPointerUp={(event) => {
          if (!dragging) return
          setVolume(shareAt(bar.current!, event), true)
          setDragging(false)
        }}
        onPointerCancel={() => setDragging(false)}
      >
        <span className="am-slider-fill" />
      </div>
      <button
        type="button"
        className="am-vol-speaker"
        aria-label={text.appleMusic.volume}
        onClick={() => setVolume(Math.min(1, volume + 0.15), true)}
      >
        <SpeakerGlyph size={26} volume={1} />
      </button>
    </div>
  )
}

/** The song's time: thick pill bar (dragged, it seeks; let go, it plays from there) between elapsed and remaining. */
function Progress({ playback, active }: { playback: Playback; active: boolean }) {
  const now = useNow(active && playback.playing)
  const bar = useRef<HTMLDivElement>(null)
  const [dragged, setDragged] = useState<number | null>(null)
  const length = playback.duration
  const position = dragged ?? positionOf(playback, now)
  const share = length > 0 ? position / length : 0
  return (
    <div className="music-progress am-now-progress">
      <span className="music-time">{clock(position)}</span>
      <div
        ref={bar}
        className={`am-slider am-time${dragged === null ? '' : ' dragging'}${playback.loading ? ' loading' : ''}`}
        role="slider"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(position)}
        style={{ '--share': share } as CSSProperties}
        onPointerDown={(event) => {
          if (length <= 0) return
          event.currentTarget.setPointerCapture(event.pointerId)
          setDragged(shareAt(bar.current!, event) * length)
        }}
        onPointerMove={(event) => {
          if (dragged !== null) setDragged(shareAt(bar.current!, event) * length)
        }}
        onPointerUp={(event) => {
          if (dragged === null) return
          seek(shareAt(bar.current!, event) * length)
          setDragged(null)
        }}
        onPointerCancel={() => setDragged(null)}
      >
        <span className="am-slider-fill" />
      </div>
      <span className="music-time">-{clock(Math.max(0, length - position))}</span>
    </div>
  )
}

/** The song's words, in the cover's place (Apple Music's Lyrics): big and bold, the line sung bright, a line
 * pressed played from; who wrote them under. */
function Words({ playback, track, active }: { playback: Playback; track: AppleMusicTrack; active: boolean }) {
  const text = useText()
  const asked = useAsked({ ask: 'lyrics', id: track.id })
  const now = useNow(active && playback.playing)
  const lyrics = asked.answer
  if (asked.failed) {
    return (
      <div className="am-lyrics-box">
        <Failed onRetry={asked.retry} />
      </div>
    )
  }
  if (!lyrics) {
    return (
      <div className="am-lyrics-box">
        <Loading />
      </div>
    )
  }
  if (lyrics.lines.length === 0) {
    return (
      <div className="am-lyrics-box">
        <p className="am-lyrics-none">{text.appleMusic.noLyrics}</p>
      </div>
    )
  }
  return (
    <LyricsLines
      className="am-lyrics"
      lyrics={lyrics}
      position={positionOf(playback, now)}
      onSeek={seek}
      after={
        lyrics.writers?.length ? (
          <small className="am-lyrics-credit">{text.appleMusic.writtenBy(lyrics.writers.join(', '))}</small>
        ) : null
      }
    />
  )
}

/** Up Next, in the cover's place: Shuffle and Repeat at its head, and the songs to come (wrapping past the
 * last song with the first ones again on Repeat All). Pressed, one plays. */
function UpNext({ playback }: { playback: Playback }) {
  const text = useText()
  const words = text.appleMusic
  const next = upNextTracks(playback, 24)
  return (
    <div className="am-up-next">
      <div className="am-up-next-head">
        <h3>{playback.context?.name ? words.from(playback.context.name) : words.upNext}</h3>
        <div className="am-up-next-modes">
          <button
            type="button"
            className={playback.shuffle ? 'am-mode-btn active' : 'am-mode-btn'}
            aria-label={text.shuffle}
            aria-pressed={playback.shuffle}
            onClick={toggleShuffle}
          >
            <ShuffleGlyph size={28} />
          </button>
          <button
            type="button"
            className={playback.repeat !== 'off' ? 'am-mode-btn active' : 'am-mode-btn'}
            aria-label={words.repeat}
            aria-pressed={playback.repeat !== 'off'}
            onClick={cycleRepeat}
          >
            {playback.repeat === 'one' ? <RepeatOneGlyph size={28} /> : <RepeatGlyph size={28} />}
          </button>
        </div>
      </div>
      <div className="am-up-next-list">
        {next.length === 0 && <p className="am-empty">{words.empty}</p>}
        {next.map(({ track: song, offset }) => (
          <button key={`${song.id}:${offset}`} type="button" className="am-up-next-row" onClick={() => jumpTo(offset)}>
            <span className="am-song-cover">
              <Cover item={trackCover(song)} />
            </span>
            <span className="am-song-text">
              <span className="am-song-name">{song.name}</span>
              <span className="am-song-by">{song.artist}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}
