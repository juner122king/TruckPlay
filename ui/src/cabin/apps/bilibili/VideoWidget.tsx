import { useEffect, useState } from 'react'
import { go } from '../../state/store'
import { OverVideo, VideoHole } from '../youtube/VideoHole'
import { isPlaybackActive, playOrPause, skip, useBilibili } from './bilibili'
import { FullScreenGlyph, NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph, ReplayGlyph } from './glyphs'

const CONTROLS_MS = 3000

export function BilibiliVideoWidget() {
  const playback = useBilibili((store) => store.playback)
  const playing = useBilibili((store) => store.playing)
  const audioOnly = useBilibili((store) => store.audioOnly)
  const isLive = Boolean(playback?.isLive || playback?.bvid?.startsWith('live:'))
  const isPlayingNow = isPlaybackActive(playing, playback)
  const ended = !isLive && playback?.status === 'ended'
  const [controls, setControls] = useState(false)
  const [touched, setTouched] = useState(0)

  const touch = () => {
    setControls(true)
    setTouched((n) => n + 1)
  }

  useEffect(() => {
    if (!controls || !isPlayingNow) return
    const timer = setTimeout(() => setControls(false), CONTROLS_MS)
    return () => clearTimeout(timer)
  }, [controls, isPlayingNow, touched])

  if (!playback || audioOnly || playback.status === 'error') return null

  return (
    <article className="widget now-playing yt-widget bili-widget" aria-label={playback.title}>
      <VideoHole app="bilibili" className="yt-widget-video" crop />
      <OverVideo app="bilibili">
        <div
          className={controls ? 'yt-widget-over bili-widget-over shown' : 'yt-widget-over bili-widget-over'}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (controls) setControls(false)
            else touch()
          }}
        >
          {controls && (
            <>
              <div className="bili-widget-top">
                {isLive && <span className="bili-widget-live">LIVE</span>}
                <span className="yt-widget-title">{playback.title}</span>
              </div>
              <div className="yt-widget-controls">
                {!isLive && (
                  <button
                    type="button"
                    aria-label="上一集/快退"
                    onClick={() => {
                      touch()
                      skip(-1)
                    }}
                  >
                    <PreviousGlyph />
                  </button>
                )}
                <button
                  type="button"
                  className="main"
                  aria-label={ended ? '重播' : isPlayingNow ? '暂停' : '播放'}
                  onClick={() => {
                    touch()
                    playOrPause()
                  }}
                >
                  {ended ? <ReplayGlyph /> : isPlayingNow ? <PauseGlyph /> : <PlayGlyph />}
                </button>
                {!isLive && (
                  <button
                    type="button"
                    aria-label="下一集/快进"
                    onClick={() => {
                      touch()
                      skip(1)
                    }}
                  >
                    <NextGlyph />
                  </button>
                )}
              </div>
              <button
                type="button"
                className="yt-widget-full"
                aria-label="全屏播放"
                onClick={() => {
                  useBilibili.setState({ returnToPlayer: true })
                  go({ type: 'openApp', app: 'bilibili' })
                }}
              >
                <FullScreenGlyph />
              </button>
            </>
          )}
        </div>
      </OverVideo>
    </article>
  )
}
