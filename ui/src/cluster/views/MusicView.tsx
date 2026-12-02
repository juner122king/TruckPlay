import { MusicNoteGlyph } from '../components/ClusterGlyphs'
import { SpeedLimitSign } from '../components/DialGauge'
import { type ClusterState, formatGearLabel, isZhLang, speedUnit, speedValue } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

function fmtSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function MusicView({ state }: Props) {
  const { telemetry: t, media, settings, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)
  const progress = media && media.duration > 0 ? Math.max(0, Math.min(100, (media.position / media.duration) * 100)) : 0

  return (
    <div className="cl-music-layout">
      {/* Left frameless CarPlay Ultra driving column */}
      <div className="cl-music-drive">
        <div className="cl-music-speed">{spd}</div>
        <div className="cl-music-unit">{speedUnit(mph)}</div>
        <div className="cl-music-meta">
          {settings.showGear && (
            <span className="cl-center-chip">
              {gear.mode}
              {gear.number}
            </span>
          )}
          {settings.showSpeedLimit && (
            <SpeedLimitSign limitMs={t.navigationSpeedLimit} mph={mph} isAts={isAts} currentSpeedMs={t.speed} />
          )}
        </div>
      </div>

      <div className="cl-v-divider" aria-hidden="true" />

      {/* Right clean Now Playing stage */}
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
                  background: 'rgba(255, 255, 255, 0.92)',
                }}
              />
            </div>
            <div className="cl-music-times">
              <span>{media ? fmtSec(media.position) : '0:00'}</span>
              <span>{media ? fmtSec(media.duration) : '0:00'}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
