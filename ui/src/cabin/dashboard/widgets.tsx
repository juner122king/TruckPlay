import { useRef } from 'react'
import { type Backdrop, type Look, useWordsOver, wordsClass } from '../apps/music/contrast'
import { Crossfade } from '../apps/music/Crossfade'
import { VideoWidget } from '../apps/youtube/VideoWidget'
import { BilibiliVideoWidget } from '../apps/bilibili/VideoWidget'
import {
  playOrPause as playOrPauseBilibili,
  skip as skipBilibili,
  useBilibili,
  useBilibiliSource,
} from '../apps/bilibili/bilibili'
import { DouyinVideoWidget } from '../apps/douyin/VideoWidget'
import { HongguoVideoWidget } from '../apps/hongguo/VideoWidget'
import { PlayerVideoWidget } from '../apps/player/VideoWidget'
import { NextGlyph, NoteGlyph, PauseGlyph, PlayGlyph, PreviousGlyph } from '../apps/music/glyphs'
import { TrackSlide } from '../apps/music/TrackSlide'
import { useTrackTransition } from '../apps/music/useTrackTransition'
import {
  playOrPause as playOrPauseAppleMusic,
  skip as skipAppleMusic,
  useAppleMusic,
  useAppleMusicSource,
} from '../apps/music/appleMusic'
import {
  playOrPause as playOrPauseXimalaya,
  skip as skipXimalaya,
  useXimalaya,
  useXimalayaSource,
} from '../apps/ximalaya/ximalaya'
import { setRadioNowPlaying } from '../apps/radio/radio'
import {
  playOrPause as playOrPauseNetease,
  skip as skipNetease,
  useNetease,
  useNeteaseSource,
} from '../apps/netease/netease'
import {
  playOrPause as playOrPauseQqmusic,
  skip as skipQqmusic,
  useQqmusic,
  useQqmusicSource,
} from '../apps/qqmusic/qqmusic'
import { playOrPause as playOrPausePlayer, skip as skipPlayer, usePlayer, usePlayerSource } from '../apps/player/player'
import type { MediaAction, MediaSource } from '../../shared/media'
import { useLook } from '../state/hooks'
import { isReleasedApp } from '../state/apps'
import { go, useCabin } from '../state/store'
import { useMapData } from '../maps/mapData'
import { useLive } from '../state/store'
import { useText } from '../state/text'
import { nearestCity } from './destination'
import { useNowPlaying } from './useNowPlaying'
import { isNight, weatherView } from './weather'
import { WeatherGlyph } from './WeatherGlyph'
import { EMPTY, useDestinationView, useGuided, useHasDestination } from './widgetState'
import { cabClock } from '../../shared/host'

/**
 * Now Playing: what plays, the video YouTube plays first (VideoWidget), then domestic music/audio apps, then
 * Apple Music's (the Music app), then Player's; nothing playing, what played last
 * (nowPlaying.ts); none of them with anything, Not Playing. Turned off in Settings, its room goes to the others.
 */
export function NowPlayingWidget() {
  const shown = useCabin((state) => state.dashboardWidgets.nowPlaying)
  const { showing, bilibili, ximalaya, douyin, hongguo, netease, qqmusic, appleMusic, player } = useNowPlaying()
  return (
    <div className={`widget-slot${shown ? ' open' : ''}`}>
      {shown && showing === 'video' && <VideoWidget />}
      {shown && showing === 'bilibili' && bilibili && <BilibiliWidget bilibili={bilibili} />}
      {shown && showing === 'ximalaya' && ximalaya && <XimalayaWidget ximalaya={ximalaya} />}
      {shown && showing === 'douyin' && douyin && <DouyinVideoWidget />}
      {shown && showing === 'hongguo' && hongguo && <HongguoVideoWidget />}
      {shown && showing === 'netease' && netease && <NeteaseWidget netease={netease} />}
      {shown && showing === 'qqmusic' && qqmusic && <QqmusicWidget qqmusic={qqmusic} />}
      {shown && showing === 'appleMusic' && appleMusic && <AppleMusicWidget appleMusic={appleMusic} />}
      {shown && showing === 'player' && player && <PlayerWidget player={player} />}
      {shown && showing === null && <MusicWidget source={null} artwork={null} onControl={() => {}} />}
    </div>
  )
}

/** Bilibili: renders live video widget in video mode, or MusicWidget in audio-only ("听视频") mode. */
function BilibiliWidget({ bilibili }: { bilibili: NonNullable<ReturnType<typeof useBilibiliSource>> }) {
  if (!bilibili.audioOnly && bilibili.source.controls.playPause) {
    return <BilibiliVideoWidget />
  }
  return (
    <MusicWidget
      source={bilibili.source}
      artwork={bilibili.artwork}
      onOpen={() => {
        useBilibili.setState({ returnToPlayer: true })
        go({ type: 'openApp', app: 'bilibili' })
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPauseBilibili()
        else if (action === 'next') skipBilibili(1)
        else if (action === 'previous') skipBilibili(-1)
      }}
    />
  )
}

/** Apple Music's music (the Music app's): what plays, its controls, opening Music on Now Playing. */
function AppleMusicWidget({ appleMusic }: { appleMusic: NonNullable<ReturnType<typeof useAppleMusicSource>> }) {
  return (
    <MusicWidget
      source={appleMusic.source}
      artwork={appleMusic.artwork}
      onOpen={() => {
        useAppleMusic.setState({ nowPlaying: true })
        go({ type: 'openApp', app: 'music' })
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPauseAppleMusic()
        else if (action === 'next') skipAppleMusic(1)
        else if (action === 'previous') skipAppleMusic(-1)
      }}
    />
  )
}

/** Ximalaya audio: what plays, its controls, opening Ximalaya or Radio on Now Playing. */
function XimalayaWidget({ ximalaya }: { ximalaya: NonNullable<ReturnType<typeof useXimalayaSource>> }) {
  return (
    <MusicWidget
      source={ximalaya.source}
      artwork={ximalaya.artwork}
      onOpen={() => {
        if (ximalaya.radio || !isReleasedApp('ximalaya')) {
          setRadioNowPlaying(true)
          go({ type: 'openApp', app: 'radio' })
        } else {
          useXimalaya.setState({ nowPlaying: true })
          go({ type: 'openApp', app: 'ximalaya' })
        }
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPauseXimalaya()
        else if (action === 'next') skipXimalaya(1)
        else if (action === 'previous') skipXimalaya(-1)
      }}
    />
  )
}

/** NetEase Cloud Music: what plays, its controls, opening NetEase on Now Playing. */
function NeteaseWidget({ netease }: { netease: NonNullable<ReturnType<typeof useNeteaseSource>> }) {
  return (
    <MusicWidget
      source={netease.source}
      artwork={netease.artwork}
      onOpen={() => {
        useNetease.setState({ nowPlaying: true })
        go({ type: 'openApp', app: 'netease' })
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPauseNetease()
        else if (action === 'next') skipNetease(1)
        else if (action === 'previous') skipNetease(-1)
      }}
    />
  )
}

/** QQ Music: what plays, its controls, opening QQ Music on Now Playing. */
function QqmusicWidget({ qqmusic }: { qqmusic: NonNullable<ReturnType<typeof useQqmusicSource>> }) {
  return (
    <MusicWidget
      source={qqmusic.source}
      artwork={qqmusic.artwork}
      onOpen={() => {
        useQqmusic.setState({ nowPlaying: true })
        go({ type: 'openApp', app: 'qqmusic' })
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPauseQqmusic()
        else if (action === 'next') skipQqmusic(1)
        else if (action === 'previous') skipQqmusic(-1)
      }}
    />
  )
}

/** Player's music or local video: shows live video widget for video playback, else MusicWidget. */
function PlayerWidget({ player }: { player: NonNullable<ReturnType<typeof usePlayerSource>> }) {
  if (player.isVideo) {
    return <PlayerVideoWidget />
  }
  return (
    <MusicWidget
      source={player.source}
      artwork={player.artwork}
      onOpen={() => {
        usePlayer.setState({ nowPlaying: true })
        go({ type: 'openApp', app: 'player' })
      }}
      onControl={(action) => {
        if (action === 'playPause') playOrPausePlayer()
        else if (action === 'next') skipPlayer(1)
        else if (action === 'previous') skipPlayer(-1)
      }}
    />
  )
}

/** Behind Now Playing's words, in each look: the blurred cover at its opacity (dashboard.css) over the look's
 * glass, on the page behind an app (what's under the glass, roughly). */
const WIDGET_BACKDROPS: Record<Look, Backdrop> = {
  dark: { cover: 0.55, rest: [40, 40, 42] },
  light: { cover: 0.55, rest: [248, 248, 250] },
}

/**
 * Now Playing's music: a source's track, tinted by its album art (a blurred copy behind the glass). Track
 * changes animate (the new cover waited for, the text sliding, cover and tint crossfading). The track opens
 * its app (if WestPlay has one for it); the controls work in place, on what's playing now. Over a cover the
 * look's words wouldn't read on, the other look's (a light cover: dark words); the glass and tint stay.
 */
function MusicWidget({
  source,
  artwork,
  onOpen,
  onControl,
}: {
  source: MediaSource | null
  artwork: string | null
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

  return (
    <article className={`widget glass now-playing ${wordsClass(ink)}`}>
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
                <NoteGlyph size={36} />
              </span>
            )
          }
        />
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
      </button>
      <div className="controls">
        <button
          type="button"
          aria-label={text.previous}
          disabled={!controls?.previous}
          onClick={() => onControl('previous')}
        >
          <PreviousGlyph size={34} />
        </button>
        <button
          type="button"
          aria-label={playing ? text.pause : text.play}
          disabled={!controls?.playPause}
          onClick={() => onControl('playPause')}
        >
          {playing ? <PauseGlyph size={40} /> : <PlayGlyph size={40} />}
        </button>
        <button type="button" aria-label={text.next} disabled={!controls?.next} onClick={() => onControl('next')}>
          <NextGlyph size={34} />
        </button>
      </div>
    </article>
  )
}

/**
 * Where the truck is headed, our "live activity" (destination.ts): the job's pickup and then its delivery
 * (deadline and distance left), or where the game's route ends; folded away without either, as the
 * guidance card comes and goes.
 */
export function DestinationWidget() {
  const view = useDestinationView()
  const shown = useCabin((state) => state.dashboardWidgets.destination) && view !== EMPTY
  return (
    <div className={`widget-slot${shown ? ' open' : ''}`}>
      {shown && (
        <article className="widget glass job">
          <div className="kicker">{view.kicker}</div>
          <div className="destination">{view.title}</div>
          {view.subtitle && <div className="place">{view.subtitle}</div>}
          <div className={`deadline${view.late ? ' late' : ''}`}>{view.detail}</div>
        </article>
      )}
    </div>
  )
}

/** How many widgets the column holds at most: the weather comes in only where there's room. */
const COLUMN = 3

/**
 * The weather where the truck is, as CarPlay's weather widget (weather.ts): the nearest city, the weather
 * and its symbol. The column holds three widgets: it comes in where there's room (turn-by-turn, Now Playing
 * or the destination not showing: no route, no job, or turned off in Settings), as they come and go; and
 * not without the weather (no game, or one whose weather isn't read), or turned off itself.
 */
/** Minimum truck movement (metres) before re-scanning all map city labels for the weather widget. */
const WEATHER_CITY_MOVE_SQ = 500 * 500

export function WeatherWidget() {
  const text = useText()
  const labels = useMapData()?.labels
  const widgets = useCabin((state) => state.dashboardWidgets)
  const guided = useGuided()
  const hasDestination = useHasDestination()
  const others = [guided, widgets.nowPlaying, widgets.destination && hasDestination].filter(Boolean).length
  const room = widgets.weather && others < COLUMN
  const weather = useLive((state) => state.weather)
  const night = useLive((state) => isNight(state.telemetry ? cabClock(state.telemetry, state.clockShift) : 0))
  const cachedCity = useRef<{
    labels: typeof labels
    x: number
    z: number
    place: ReturnType<typeof nearestCity>
  } | null>(null)
  const place = useLive((state) => {
    const t = state.telemetry
    if (!t || !labels) return null
    const prev = cachedCity.current
    if (prev && prev.labels === labels) {
      const dx = t.x - prev.x
      const dz = t.z - prev.z
      if (dx * dx + dz * dz < WEATHER_CITY_MOVE_SQ) return prev.place
    }
    const found = nearestCity([t.x, t.z], labels)
    cachedCity.current = { labels, x: t.x, z: t.z, place: found }
    return found
  })
  const view = weather ? weatherView(weather, night ? 0 : 720, place, text) : null
  return (
    <div className={`widget-slot${room && view ? ' open' : ''}`}>
      {view && (
        <article className="widget glass weather" aria-label={[view.place, view.condition].filter(Boolean).join(', ')}>
          <div className="weather-text">
            {view.place && <div className="place">{view.place}</div>}
            <div className="condition">{view.condition}</div>
          </div>
          <WeatherGlyph symbol={view.symbol} size={84} />
        </article>
      )}
    </div>
  )
}
