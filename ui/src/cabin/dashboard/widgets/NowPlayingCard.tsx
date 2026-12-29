import { useEffect, useState } from 'react'
import type { MediaAction, MediaSource } from '../../../shared/media'
import { BilibiliVideoWidget } from '../../apps/bilibili/VideoWidget'
import { DouyinVideoWidget } from '../../apps/douyin/VideoWidget'
import { HongguoVideoWidget } from '../../apps/hongguo/VideoWidget'
import { type Backdrop, type Look, useWordsOver, wordsClass } from '../../apps/music/contrast'
import { Crossfade } from '../../apps/music/Crossfade'
import { NextGlyph, NoteGlyph, PauseGlyph, PlayGlyph, PreviousGlyph } from '../../apps/music/glyphs'
import { TrackSlide } from '../../apps/music/TrackSlide'
import { useTrackTransition } from '../../apps/music/useTrackTransition'
import { PlayerVideoWidget } from '../../apps/player/VideoWidget'
import { VideoWidget } from '../../apps/youtube/VideoWidget'
import { type AppId, APPS } from '../../state/apps'
import { useAppIcon, useLook } from '../../state/hooks'
import { useCabin } from '../../state/store'
import { useText } from '../../state/text'
import { type MediaProgressSnapshot, useNowPlaying } from '../useNowPlaying'

const WIDGET_BACKDROPS: Record<Look, Backdrop> = {
  dark: { cover: 0.55, rest: [40, 40, 42] },
  light: { cover: 0.55, rest: [248, 248, 250] },
}

const PROGRESS_TICK_MS = 1000

/**
 * Dashboard Now Playing card:
 * - Video sources render their dedicated live `VideoWidget` (clean VideoHole + touch HUD).
 * - Audio sources render a Liquid Glass card with blurred album-art tint, source micro-badge,
 *   slim native `<progress>` playback bar, and independent transport controls.
 */
export function NowPlayingCard() {
  const { descriptor } = useNowPlaying()
  if (descriptor.kind === 'video') {
    switch (descriptor.app) {
      case 'youtube':
        return <VideoWidget />
      case 'bilibili':
        return <BilibiliVideoWidget />
      case 'douyin':
        return <DouyinVideoWidget />
      case 'hongguo':
        return <HongguoVideoWidget />
      case 'player':
        return <PlayerVideoWidget />
    }
  }
  if (descriptor.kind === 'audio') {
    return (
      <MusicCard
        app={descriptor.app}
        source={descriptor.source}
        artwork={descriptor.artwork}
        readProgress={descriptor.readProgress}
        onOpen={descriptor.onOpen}
        onControl={descriptor.onControl}
      />
    )
  }
  return <MusicCard app={null} source={null} artwork={null} onControl={() => {}} />
}

function MusicCard({
  app,
  source,
  artwork,
  readProgress,
  onOpen,
  onControl,
}: {
  app: AppId | null
  source: MediaSource | null
  artwork: string | null
  readProgress?: () => MediaProgressSnapshot | null
  onOpen?(): void
  onControl(action: MediaAction): void
}) {
  const transition = useTrackTransition(source, artwork)
  const albumArt = useCabin((state) => state.albumArt)
  const cover = albumArt ? (transition.shown?.artwork ?? null) : null
  const controls = source?.controls
  const playing = source?.status === 'playing'
  const text = useText()
  const ink = useWordsOver(cover, useLook().appearance, WIDGET_BACKDROPS)
  const progress = useLiveMediaProgress(readProgress, Boolean(playing), Boolean(source?.live))

  return (
    <article className={`widget glass now-playing ${wordsClass(ink)}`} aria-label={text.nowPlaying}>
      <Crossfade value={cover} className="np-tint" render={(url) => url && <img src={url} alt="" aria-hidden />} />
      <button type="button" className="np-top" onClick={onOpen} disabled={!onOpen}>
        <Crossfade
          value={cover}
          className="art"
          render={(url) =>
            url ? (
              <img src={url} alt="" />
            ) : (
              <span className="art-placeholder" aria-hidden>
                <NoteGlyph size={32} />
              </span>
            )
          }
        />
        <div className="np-meta">
          {app && <SourceBadge app={app} live={Boolean(source?.live)} />}
          <TrackSlide
            transition={transition}
            className="track"
            layerClassName="track-lines"
            render={(track) => (
              <>
                <span className="title">{track?.source.title ?? text.notPlaying}</span>
                {track && <span className="artist">{track.source.artist}</span>}
              </>
            )}
          />
        </div>
      </button>
      {progress !== null && (
        <progress
          className="np-progress"
          max={1000}
          value={Math.round((progress.position / progress.duration) * 1000)}
          aria-label={text.nowPlaying}
        />
      )}
      <div className="controls">
        <button
          type="button"
          aria-label={text.previous}
          disabled={!controls?.previous}
          onClick={() => onControl('previous')}
        >
          <PreviousGlyph size={30} />
        </button>
        <button
          type="button"
          className="np-play-btn"
          aria-label={playing ? text.pause : text.play}
          disabled={!controls?.playPause}
          onClick={() => onControl('playPause')}
        >
          {playing ? <PauseGlyph size={36} /> : <PlayGlyph size={36} />}
        </button>
        <button type="button" aria-label={text.next} disabled={!controls?.next} onClick={() => onControl('next')}>
          <NextGlyph size={30} />
        </button>
      </div>
    </article>
  )
}

function SourceBadge({ app, live }: { app: AppId; live: boolean }) {
  const icon = useAppIcon(APPS[app].icon)
  const text = useText()
  return (
    <span className="np-source-row">
      <span className="np-source-badge">
        <img className="np-source-icon" src={icon} alt="" aria-hidden />
        <span className="np-source-name">{text.apps[app]}</span>
      </span>
      {live && <span className="np-live-pill">{text.dashboard.liveBadge}</span>}
    </span>
  )
}

function useLiveMediaProgress(
  readProgress: (() => MediaProgressSnapshot | null) | undefined,
  playing: boolean,
  live: boolean,
): MediaProgressSnapshot | null {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!readProgress || live || !playing) return
    const timer = window.setInterval(() => setTick((n) => n + 1), PROGRESS_TICK_MS)
    return () => window.clearInterval(timer)
  }, [readProgress, playing, live])
  return !readProgress || live ? null : readProgress()
}
