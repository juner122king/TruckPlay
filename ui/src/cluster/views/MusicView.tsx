import { useEffect, useState } from 'react'
import type { ClusterMediaSnapshot } from '../../shared/host'
import { MusicNoteGlyph } from '../components/ClusterGlyphs'
import { DriveRail } from '../components/DriveRail'
import { type ClusterState, computeMediaPosition, isZhLang } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rem}` : `${m}:${rem}`
}

function useMediaPosition(media: ClusterMediaSnapshot | null, lite: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const ticking = Boolean(
    media &&
    media.playing &&
    !media.loading &&
    !media.live &&
    typeof media.updatedAt === 'number' &&
    Number.isFinite(media.updatedAt),
  )

  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNowMs(Date.now()), lite ? 1000 : 250)
    return () => clearInterval(timer)
  }, [ticking, lite, media?.updatedAt, media?.position, media?.rate])

  return computeMediaPosition(media, nowMs)
}

export function MusicView({ state }: Props) {
  const { media, settings, language, lite } = state
  const zh = isZhLang(language)
  const isLive = Boolean(media?.live)
  const position = useMediaPosition(media, Boolean(lite))
  const progress = isLive
    ? 100
    : media && media.duration > 0
      ? Math.max(0, Math.min(100, (position / media.duration) * 100))
      : 0

  return (
    <div className="cl-rail-layout">
      <DriveRail state={state} />

      <div className="cl-v-divider" aria-hidden="true" />

      <div className="cl-rail-content">
        <div className="cl-music-stage">
          <div className="cl-music-cover">
            {media?.artwork ? (
              <img src={media.artwork} alt="" className="cl-music-cover-img" />
            ) : (
              <div className="cl-music-cover-fallback">
                <MusicNoteGlyph className="cl-music-fallback-svg" />
              </div>
            )}
          </div>

          <div className="cl-music-info">
            <div className="cl-music-source">
              <span>{media?.source ?? (zh ? '车机媒体' : 'MEDIA')}</span>
              {media?.playing && (
                <span className="cl-eq-bars" style={{ color: settings.accentColor }} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </div>
            <div className="cl-music-title">{media?.title ?? (zh ? '当前无正在播放的音乐' : 'Nothing Playing')}</div>
            <div className="cl-music-artist">
              {media?.artist ?? (zh ? '在车机端打开音乐应用开始播放' : 'Start playback from Cabin apps')}
            </div>

            <div className="cl-music-progress-wrap">
              <div className="cl-music-progress-track">
                <div
                  className="cl-music-progress-fill"
                  style={{
                    transform: `scaleX(${(progress / 100).toFixed(4)})`,
                    background: isLive ? settings.accentColor : 'rgba(255, 255, 255, 0.92)',
                  }}
                />
              </div>
              <div className="cl-music-times">
                {isLive ? (
                  <>
                    <span>{zh ? '直播中' : 'LIVE'}</span>
                    <span />
                  </>
                ) : (
                  <>
                    <span>{media ? fmtSec(position) : '0:00'}</span>
                    <span>{media ? fmtSec(media.duration) : '0:00'}</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
