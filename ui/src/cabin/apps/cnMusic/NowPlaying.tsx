import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import type { Lyrics } from '../../../shared/host'
import { useLook } from '../../state/hooks'
import { useCabin } from '../../state/store'
import { LyricsLines } from '../Lyrics'
import { Crossfade } from '../music/Crossfade'
import {
  type Backdrop,
  type Look,
  useBackdropLight,
  useSidebarWords,
  useWordsOver,
  wordsClass,
} from '../music/contrast'
import {
  ChevronDownGlyph,
  CloseGlyph,
  LyricsGlyph,
  NextGlyph,
  NoteGlyph,
  PauseGlyph,
  PlayGlyph,
  PreviousGlyph,
  QueueGlyph,
  RepeatGlyph,
  RepeatOneGlyph,
  ShuffleGlyph,
  SpeakerGlyph,
} from '../music/glyphs'
import { type CnMusicStoreHandle, type CnMusicTrack, positionOf } from './createStore'
import { HeartGlyph, TrashGlyph } from './glyphs'
import { PlaybackNoticeBanner } from './PlaybackNoticeBanner'

const NOW_PLAYING_BACKDROPS: Record<Look, Backdrop> = {
  dark: { cover: 0.58, rest: [0, 0, 0] },
  light: { cover: 0.55, rest: [255, 255, 255] },
}

type StageMode = 'vinyl' | 'lyrics' | 'queue'

function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '00:00'
  const m = Math.floor(secs / 60)
  const s = Math.floor(secs % 60)
  return `${m < 10 ? `0${m}` : m}:${s < 10 ? `0${s}` : s}`
}

function usePlaybackClock(running: boolean): number {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(performance.now()), 250)
    return () => clearInterval(timer)
  }, [running])
  return now
}

export interface CnMusicPlayerBrand<
  TTrack extends CnMusicTrack = CnMusicTrack,
  TTab extends string = string,
  TMyCategory extends string = string,
> {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  brandName: string
  brandMark: ReactNode
  nowClassName: string
  defaultDuration: number
  tonearmAccent: string
  supportsLyrics: boolean
  supportsLoginRequired: boolean
  syncSidebarWords: boolean
  vipIcon: ReactNode
  getVipBadge(track: TTrack): string | null
}

/** Floating glass capsule mini player anchored at the bottom of the domestic music panel. */
export function CnMusicMiniPlayer<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  brand,
  aside,
}: {
  brand: CnMusicPlayerBrand<TTrack, TTab, TMyCategory>
  aside: boolean
}) {
  const { store } = brand
  const playback = store.useStore((s) => s.playback)
  const playing = store.useStore((s) => Boolean(s.playing))
  const open = store.useStore((s) => s.nowPlaying)
  const queue = store.useStore((s) => s.queue)
  const queueOpen = store.useStore((s) => s.queueOpen)
  const albumArt = useCabin((s) => s.albumArt)
  const barRef = useRef<HTMLDivElement>(null)
  const away = open || aside
  const light = useBackdropLight(barRef, Boolean(playback) && !away)
  const now = usePlaybackClock(Boolean(playback && playback.status === 'playing' && !away))

  if (!playback) return null

  const activeTrack =
    queue.find((t) =>
      playback.trackId ? t.id === playback.trackId : t.title === playback.title && t.artist === playback.artist,
    ) || null
  const vipBadge = activeTrack ? brand.getVipBadge(activeTrack) : null
  const duration = playback.duration || brand.defaultDuration
  const current = positionOf(playback, Math.max(now, playback.at))
  const share = duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0
  const cover = albumArt ? (playback.artwork ?? null) : null

  return (
    <div
      ref={barRef}
      className={`cnm-mini glass${away ? ' away' : ''}${light ? ' on-light' : ''}`}
      inert={away || undefined}
    >
      <button
        type="button"
        className="cnm-mini-open"
        aria-label={`打开正在播放：${playback.title} - ${playback.artist}`}
        onClick={() => store.toggleFullscreenPlayer(true)}
      >
        <div className={`cnm-mini-vinyl${playing ? ' spinning' : ''}`} aria-hidden="true">
          {cover ? (
            <img src={cover} alt="" referrerPolicy="no-referrer" />
          ) : (
            <span className="cnm-mini-art-fallback">
              <NoteGlyph size={22} />
            </span>
          )}
          <span className="cnm-mini-spindle" />
        </div>

        <div className="cnm-mini-text">
          <div className="cnm-mini-title-row">
            <span className="cnm-mini-name">{playback.title}</span>
            {vipBadge && <span className="cnm-badge-vip">{vipBadge}</span>}
          </div>
          <span className="cnm-mini-by">{playback.artist}</span>
        </div>
      </button>

      <button
        type="button"
        className="cnm-mini-button"
        aria-label={playing ? '暂停' : '播放'}
        onClick={store.playOrPause}
      >
        {playing ? <PauseGlyph size={32} /> : <PlayGlyph size={32} />}
      </button>

      <button type="button" className="cnm-mini-button" aria-label="下一首" onClick={() => store.skip(1)}>
        <NextGlyph size={34} />
      </button>

      <button
        type="button"
        className={`cnm-mini-button${queueOpen ? ' active' : ''}`}
        aria-label="播放队列"
        aria-pressed={queueOpen}
        onClick={() => store.toggleQueue()}
      >
        <QueueGlyph size={26} />
      </button>

      <span className="cnm-mini-progress" style={{ '--share': share } as CSSProperties} aria-hidden="true" />
    </div>
  )
}

function NowProgress<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  store,
  defaultDuration,
  open,
}: {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  defaultDuration: number
  open: boolean
}) {
  const playback = store.useStore((s) => s.playback)
  const [scrubPos, setScrubPos] = useState<number | null>(null)
  const scrubbingRef = useRef(false)
  const now = usePlaybackClock(Boolean(open && playback && playback.status === 'playing' && scrubPos === null))
  if (!playback) return null
  const duration = playback.duration || defaultDuration
  const displayPos = scrubPos ?? Math.min(duration, Math.max(0, positionOf(playback, Math.max(now, playback.at))))
  const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (displayPos / duration) * 100)) : 0

  return (
    <div className="cnm-now-progress">
      <span className="cnm-now-time">{formatTime(displayPos)}</span>
      <input
        type="range"
        className="cnm-range cnm-seek-range"
        min={0}
        max={duration}
        step={0.5}
        value={displayPos}
        aria-label="播放进度"
        aria-valuetext={`${formatTime(displayPos)} / ${formatTime(duration)}`}
        tabIndex={open ? 0 : -1}
        style={{ '--slider-progress': `${progressPercent}%` } as CSSProperties}
        onPointerDown={() => {
          scrubbingRef.current = true
        }}
        onChange={(e) => {
          const next = Number(e.target.value)
          if (scrubbingRef.current) setScrubPos(next)
          else store.seek(next)
        }}
        onPointerUp={(e) => {
          if (!scrubbingRef.current) return
          scrubbingRef.current = false
          const target = Number(e.currentTarget.value)
          setScrubPos(null)
          store.seek(target)
        }}
        onPointerCancel={() => {
          scrubbingRef.current = false
          setScrubPos(null)
        }}
        onBlur={() => {
          if (scrubbingRef.current) {
            scrubbingRef.current = false
            setScrubPos(null)
          }
        }}
      />
      <span className="cnm-now-time">{formatTime(duration)}</span>
    </div>
  )
}

function NowLyricsPane<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  store,
  defaultDuration,
  open,
  lyrics,
}: {
  store: CnMusicStoreHandle<TTrack, TTab, TMyCategory>
  defaultDuration: number
  open: boolean
  lyrics: Lyrics
}) {
  const playback = store.useStore((s) => s.playback)
  const now = usePlaybackClock(Boolean(open && playback && playback.status === 'playing'))
  const duration = playback?.duration || defaultDuration
  const pos = playback ? Math.min(duration, Math.max(0, positionOf(playback, Math.max(now, playback.at)))) : 0
  return <LyricsLines className="cnm-lyrics" lyrics={lyrics} position={pos} onSeek={store.seek} />
}

/** Fullscreen CarPlay Now Playing overlay with Vinyl turntable, optional Synced Lyrics, and Inline Queue. */
export function CnMusicNowPlaying<TTrack extends CnMusicTrack, TTab extends string, TMyCategory extends string>({
  brand,
}: {
  brand: CnMusicPlayerBrand<TTrack, TTab, TMyCategory>
}) {
  const { store } = brand
  const playback = store.useStore((s) => s.playback)
  const playing = store.useStore((s) => Boolean(s.playing))
  const open = store.useStore((s) => s.nowPlaying)
  const direction = store.useStore((s) => s.direction)
  const playMode = store.useStore((s) => s.playMode)
  const likedTrackIds = store.useStore((s) => s.likedTrackIds)
  const queue = store.useStore((s) => s.queue)
  const queueIndex = store.useStore((s) => s.queueIndex)
  const volume = store.useStore((s) => s.volume)
  const lyrics = store.useStore((s) => s.lyrics)
  const lyricsTrackId = store.useStore((s) => s.lyricsTrackId)
  const lyricsLoading = store.useStore((s) => s.lyricsLoading)
  const albumArt = useCabin((s) => s.albumArt)

  const [stage, setStage] = useState<StageMode>('vinyl')
  const beforeMuteRef = useRef(volume > 0 ? volume : 0.6)
  const metalGradId = useId()

  const cover = albumArt ? (playback?.artwork ?? null) : null
  const ink = useWordsOver(cover, useLook().appearance, NOW_PLAYING_BACKDROPS)
  useSidebarWords('now', brand.syncSidebarWords && open && playback ? wordsClass(ink) : null)

  const activeTrack = playback
    ? queue.find((t) =>
        playback.trackId ? t.id === playback.trackId : t.title === playback.title && t.artist === playback.artist,
      ) || null
    : null
  const currentTrackId = activeTrack?.id || playback?.trackId || ''

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') store.toggleFullscreenPlayer(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, store])

  useEffect(() => {
    if (
      brand.supportsLyrics &&
      open &&
      stage === 'lyrics' &&
      currentTrackId &&
      lyricsTrackId !== currentTrackId &&
      !lyricsLoading
    ) {
      store.requestLyrics(currentTrackId, activeTrack?.songId)
    }
  }, [brand.supportsLyrics, open, stage, currentTrackId, activeTrack?.songId, lyricsTrackId, lyricsLoading, store])

  if (!playback) return null

  const volumePercent = Math.round(Math.min(1, Math.max(0, volume)) * 100)
  const vipBadge = activeTrack ? brand.getVipBadge(activeTrack) : null
  const isLiked = currentTrackId ? likedTrackIds.includes(currentTrackId) : false
  const modeLabel = playMode === 'loop' ? '列表循环' : playMode === 'shuffle' ? '随机播放' : '单曲循环'

  const close = () => store.toggleFullscreenPlayer(false)
  const toggleStage = (target: Exclude<StageMode, 'vinyl'>) =>
    setStage((current) => (current === target ? 'vinyl' : target))

  return (
    <div
      className={`cnm-now ${brand.nowClassName} ${wordsClass(ink)}${open ? ' open' : ''}`}
      aria-hidden={!open}
      inert={!open}
    >
      <Crossfade
        value={cover}
        className="cnm-now-backdrop"
        render={(url) => url && <img src={url} alt="" referrerPolicy="no-referrer" />}
      />

      <section className="app-panel cnm-now-panel" aria-label={`${brand.brandName}正在播放`}>
        <div className="cnm-now-layout">
          <div className="cnm-now-header">
            <button
              type="button"
              className="cnm-corner glass"
              aria-label="收起播放器"
              tabIndex={open ? 0 : -1}
              onClick={close}
            >
              <ChevronDownGlyph size={34} />
            </button>

            <div className="cnm-now-brand">
              {brand.brandMark}
              <span>{brand.brandName}</span>
            </div>

            {brand.supportsLyrics ? (
              <div className="cnm-now-corners">
                <button
                  type="button"
                  className={`cnm-corner glass${stage === 'lyrics' ? ' cnm-on' : ''}`}
                  aria-label="歌词"
                  aria-pressed={stage === 'lyrics'}
                  tabIndex={open ? 0 : -1}
                  onClick={() => toggleStage('lyrics')}
                >
                  <LyricsGlyph size={30} />
                </button>

                <button
                  type="button"
                  className={`cnm-corner glass${stage === 'queue' ? ' cnm-on' : ''}`}
                  aria-label="播放队列"
                  aria-pressed={stage === 'queue'}
                  tabIndex={open ? 0 : -1}
                  onClick={() => toggleStage('queue')}
                >
                  <QueueGlyph size={30} />
                  {queue.length > 0 && <span className="cnm-corner-badge">{queue.length}</span>}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`cnm-corner glass${stage === 'queue' ? ' cnm-on' : ''}`}
                aria-label="播放队列"
                aria-pressed={stage === 'queue'}
                tabIndex={open ? 0 : -1}
                onClick={() => toggleStage('queue')}
              >
                <QueueGlyph size={30} />
                {queue.length > 0 && <span className="cnm-corner-badge">{queue.length}</span>}
              </button>
            )}
          </div>

          <div className="cnm-now-info">
            <div
              key={`${playback.trackId || playback.title}:${playback.artist}`}
              className={`cnm-now-text ${direction === -1 ? 'from-left' : 'from-right'}`}
            >
              <div className="cnm-now-title-row">
                <h1 className="cnm-now-title">{playback.title}</h1>
                {vipBadge && <span className="cnm-now-vip">{vipBadge}</span>}
              </div>
              <p className="cnm-now-artist">{playback.artist}</p>
              {activeTrack?.album && <p className="cnm-now-album">{activeTrack.album}</p>}
            </div>

            <PlaybackNoticeBanner
              store={store}
              vipIcon={brand.vipIcon}
              supportsLoginRequired={brand.supportsLoginRequired}
              className="cnm-now-notice"
            />

            <div className="cnm-now-controls">
              <button
                type="button"
                className="cnm-now-button"
                aria-label="上一首"
                tabIndex={open ? 0 : -1}
                onClick={() => store.skip(-1)}
              >
                <PreviousGlyph size={52} />
              </button>

              <button
                type="button"
                className="cnm-now-button primary"
                aria-label={playing ? '暂停' : '播放'}
                tabIndex={open ? 0 : -1}
                onClick={store.playOrPause}
              >
                {playing ? <PauseGlyph size={72} /> : <PlayGlyph size={72} />}
              </button>

              <button
                type="button"
                className="cnm-now-button"
                aria-label="下一首"
                tabIndex={open ? 0 : -1}
                onClick={() => store.skip(1)}
              >
                <NextGlyph size={52} />
              </button>
            </div>
          </div>

          {stage === 'queue' ? (
            <div className="cnm-now-queue" role="region" aria-label="待播队列">
              <div className="cnm-now-queue-head">
                <h3>待播队列 ({queue.length})</h3>
                {queue.length > 0 && (
                  <button
                    type="button"
                    className="cnm-now-queue-clear"
                    onClick={store.clearQueue}
                    aria-label="清空队列"
                    tabIndex={open ? 0 : -1}
                  >
                    <TrashGlyph size={16} />
                    <span>清空</span>
                  </button>
                )}
              </div>

              {queue.length === 0 ? (
                <p className="cnm-now-queue-empty">当前播放队列为空</p>
              ) : (
                <div className="cnm-now-queue-list">
                  {queue.map((track, idx) => {
                    const isCurrent = idx === queueIndex
                    const isUnplayable = track.playable === false
                    return (
                      <div
                        key={`${track.id}-${idx}`}
                        className={`cnm-now-queue-row${isCurrent ? ' active' : ''}${isUnplayable ? ' unplayable' : ''}`}
                      >
                        <button
                          type="button"
                          className="cnm-now-queue-main"
                          tabIndex={open ? 0 : -1}
                          onClick={() => store.playQueueTrack(idx)}
                          aria-current={isCurrent ? 'true' : undefined}
                        >
                          <span className="cnm-now-queue-idx">
                            {isCurrent ? (
                              <span className="cnm-sound-bars" aria-hidden="true">
                                <i className={`b1${open && playing ? ' anim' : ''}`} />
                                <i className={`b2${open && playing ? ' anim' : ''}`} />
                                <i className={`b3${open && playing ? ' anim' : ''}`} />
                              </span>
                            ) : (
                              idx + 1
                            )}
                          </span>
                          <span className="cnm-now-queue-meta">
                            <strong>{track.title}</strong>
                            <span>{track.artist}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="cnm-now-queue-remove"
                          tabIndex={open ? 0 : -1}
                          aria-label={`移除 ${track.title}`}
                          onClick={() => store.removeFromQueue(idx)}
                        >
                          <CloseGlyph size={16} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          ) : brand.supportsLyrics && stage === 'lyrics' ? (
            lyricsLoading ? (
              <div className="cnm-lyrics-box" role="status">
                <span className="cnm-spinner" aria-hidden="true" />
              </div>
            ) : !lyrics || lyrics.lines.length === 0 ? (
              <div className="cnm-lyrics-box">
                <p className="cnm-lyrics-none">暂无歌词</p>
              </div>
            ) : (
              <NowLyricsPane store={store} defaultDuration={brand.defaultDuration} open={open} lyrics={lyrics} />
            )
          ) : (
            <div className="cnm-vinyl-stage" aria-hidden="true">
              <div className={`cnm-vinyl-assembly ${open && playing ? 'playing' : 'paused'}`}>
                <div className="cnm-vinyl-platter">
                  <div className="cnm-vinyl-disc">
                    <div className="cnm-vinyl-grooves" />
                    <div className="cnm-vinyl-label">
                      {cover ? (
                        <img src={cover} alt="" className="cnm-vinyl-art" referrerPolicy="no-referrer" />
                      ) : (
                        <span className="cnm-vinyl-fallback">
                          <NoteGlyph size={56} />
                        </span>
                      )}
                      <span className="cnm-vinyl-spindle" />
                    </div>
                  </div>
                </div>

                <div className={`cnm-tonearm ${playing ? 'arm-playing' : 'arm-paused'}`}>
                  <svg viewBox="0 0 100 180" className="cnm-tonearm-svg">
                    <defs>
                      <linearGradient id={metalGradId} x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stopColor="#ffffff" />
                        <stop offset="45%" stopColor="#d1d5db" />
                        <stop offset="70%" stopColor="#9ca3af" />
                        <stop offset="100%" stopColor="#4b5563" />
                      </linearGradient>
                    </defs>
                    <g filter="drop-shadow(2px 5px 6px rgba(0,0,0,0.5))">
                      <circle cx="78" cy="24" r="16" fill="#18181b" stroke="#3f3f46" strokeWidth="2" />
                      <circle cx="78" cy="24" r="9" fill={`url(#${metalGradId})`} />
                      <circle cx="78" cy="24" r="3" fill="#111827" />
                      <path
                        d="M78 24 Q68 70 54 110 L44 140"
                        fill="none"
                        stroke={`url(#${metalGradId})`}
                        strokeWidth="4"
                        strokeLinecap="round"
                      />
                      <rect
                        x="36"
                        y="138"
                        width="14"
                        height="22"
                        rx="3"
                        transform="rotate(18 43 149)"
                        fill="#18181b"
                        stroke="#a1a1aa"
                        strokeWidth="1.5"
                      />
                      <circle cx="41" cy="155" r="2.5" fill={brand.tonearmAccent} />
                    </g>
                  </svg>
                </div>
              </div>
            </div>
          )}

          <NowProgress store={store} defaultDuration={brand.defaultDuration} open={open} />

          <div className="cnm-now-extras">
            <button
              type="button"
              className={`cnm-now-button small${playMode !== 'loop' ? ' active' : ''}`}
              onClick={store.togglePlayMode}
              aria-label={`播放模式：${modeLabel}`}
              title={modeLabel}
              tabIndex={open ? 0 : -1}
            >
              {playMode === 'loop' && <RepeatGlyph size={32} />}
              {playMode === 'shuffle' && <ShuffleGlyph size={32} />}
              {playMode === 'single' && <RepeatOneGlyph size={32} />}
            </button>

            <button
              type="button"
              className={`cnm-now-button small cnm-like-btn${isLiked ? ' liked' : ''}`}
              onClick={() => {
                if (currentTrackId) store.toggleLike(currentTrackId)
              }}
              aria-label={isLiked ? '取消喜欢' : '加入我喜欢'}
              aria-pressed={isLiked}
              tabIndex={open ? 0 : -1}
            >
              <HeartGlyph size={30} on={isLiked} />
            </button>

            <span className="cnm-now-mode-pill">{modeLabel}</span>

            <div className="cnm-volume">
              <button
                type="button"
                className="cnm-now-button small"
                aria-label={volume === 0 ? '取消静音' : '静音'}
                tabIndex={open ? 0 : -1}
                onClick={() => {
                  if (volume > 0) beforeMuteRef.current = volume
                  store.setVolume(volume > 0 ? 0 : beforeMuteRef.current)
                }}
              >
                <SpeakerGlyph size={30} volume={volume} />
              </button>
              <input
                type="range"
                className="cnm-range cnm-volume-range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                aria-label="音量"
                aria-valuetext={`${volumePercent}%`}
                tabIndex={open ? 0 : -1}
                style={{ '--slider-progress': `${volumePercent}%` } as CSSProperties}
                onChange={(e) => store.setVolume(Number(e.target.value))}
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
