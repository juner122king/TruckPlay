import { type ReactNode, useEffect, useState } from 'react'
import { FullScreenGlyph, NextGlyph, PauseGlyph, PlayGlyph, PreviousGlyph, ReplayGlyph } from '../youtube/glyphs'
import { OverVideo, VideoHole } from '../youtube/VideoHole'

const CONTROLS_MS = 3000

export interface VideoWidgetGlyphs {
  previous?: ReactNode
  next?: ReactNode
  play?: ReactNode
  pause?: ReactNode
  replay?: ReactNode
  fullScreen?: ReactNode
}

export interface VideoWidgetFrameProps {
  /** Target video app for `VideoHole`/`OverVideo` (omitted for YouTube's default hole). */
  app?: 'youtube' | 'bilibili' | 'douyin' | 'hongguo' | 'player'
  ariaLabel?: string
  className?: string
  overClassName?: string
  thumbnailSrc?: string | null
  playing: boolean
  ended?: boolean
  /** When false, hides HUD controls even if tapped (e.g., before YouTube has a current video). */
  hasContent?: boolean
  header: ReactNode
  showSkip?: boolean
  prevLabel: string
  playPauseLabel: string
  nextLabel: string
  nextDisabled?: boolean
  fullScreenLabel: string
  onPrev(): void
  onPlayPause(): void
  onNext(): void
  onFullScreen(): void
  /** Optional custom action cluster replacing the default single fullscreen button (e.g. Player close + fullscreen). */
  actionsSlot?: ReactNode
  glyphs?: VideoWidgetGlyphs
}

/**
 * Shared Dashboard live video widget shell (used by YouTube, Bilibili, Douyin, Hongguo, and local Player).
 * Handles the cropped `VideoHole`, tap-to-toggle touch HUD, 3 s auto-hide timer while playing, transport
 * controls, and fullscreen expansion.
 */
export function VideoWidgetFrame({
  app,
  ariaLabel,
  className,
  overClassName,
  thumbnailSrc,
  playing,
  ended = false,
  hasContent = true,
  header,
  showSkip = true,
  prevLabel,
  playPauseLabel,
  nextLabel,
  nextDisabled = false,
  fullScreenLabel,
  onPrev,
  onPlayPause,
  onNext,
  onFullScreen,
  actionsSlot,
  glyphs,
}: VideoWidgetFrameProps) {
  const [controls, setControls] = useState(false)
  const [touched, setTouched] = useState(0)

  const touch = () => {
    setControls(true)
    setTouched((n) => n + 1)
  }

  useEffect(() => {
    if (!controls || !playing) return
    const timer = window.setTimeout(() => setControls(false), CONTROLS_MS)
    return () => window.clearTimeout(timer)
  }, [controls, playing, touched])

  const articleClass = className ? `widget now-playing yt-widget ${className}` : 'widget now-playing yt-widget'
  const overBase = overClassName ? `yt-widget-over ${overClassName}` : 'yt-widget-over'

  return (
    <article className={articleClass} aria-label={ariaLabel}>
      <VideoHole app={app} className="yt-widget-video" crop thumbnailSrc={thumbnailSrc} />
      <OverVideo app={app}>
        <div
          className={controls ? `${overBase} shown` : overBase}
          onPointerDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (controls) setControls(false)
            else touch()
          }}
        >
          {controls && hasContent && (
            <>
              {header}
              <div className="yt-widget-controls">
                {showSkip && (
                  <button
                    type="button"
                    aria-label={prevLabel}
                    onClick={() => {
                      touch()
                      onPrev()
                    }}
                  >
                    {glyphs?.previous ?? <PreviousGlyph />}
                  </button>
                )}
                <button
                  type="button"
                  className="main"
                  aria-label={playPauseLabel}
                  onClick={() => {
                    touch()
                    onPlayPause()
                  }}
                >
                  {ended
                    ? (glyphs?.replay ?? <ReplayGlyph />)
                    : playing
                      ? (glyphs?.pause ?? <PauseGlyph />)
                      : (glyphs?.play ?? <PlayGlyph />)}
                </button>
                {showSkip && (
                  <button
                    type="button"
                    aria-label={nextLabel}
                    disabled={nextDisabled}
                    onClick={() => {
                      touch()
                      onNext()
                    }}
                  >
                    {glyphs?.next ?? <NextGlyph />}
                  </button>
                )}
              </div>
              {actionsSlot ?? (
                <button type="button" className="yt-widget-full" aria-label={fullScreenLabel} onClick={onFullScreen}>
                  {glyphs?.fullScreen ?? <FullScreenGlyph />}
                </button>
              )}
            </>
          )}
        </div>
      </OverVideo>
    </article>
  )
}
