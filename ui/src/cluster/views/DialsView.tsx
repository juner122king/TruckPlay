import { DialGauge, SpeedLimitSign } from '../components/DialGauge'
import {
  type ClusterState,
  computeShiftHint,
  formatDistance,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'
import { ClusterMiniMap } from './ClusterMiniMap'

interface Props {
  state: ClusterState
  preview?: boolean
}

function turnGlyph(turn: string | null): string {
  switch (turn) {
    case 'left':
      return '↰'
    case 'slight-left':
      return '↖'
    case 'right':
      return '↱'
    case 'slight-right':
      return '↗'
    case 'roundabout':
      return '⟳'
    case 'u-turn':
      return '↶'
    default:
      return '↑'
  }
}

export function DialsView({ state, preview = false }: Props) {
  const { telemetry: t, settings, profile, nav, media, job, trip, mph, isAts, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const maxSpd = mph ? 90 : 140
  const rpmLimit = t.rpmLimit && t.rpmLimit > 800 ? t.rpmLimit : 2500
  const maxRpm = Math.ceil(rpmLimit / 500) * 500
  const gear = formatGearLabel(t)
  const shiftHint = computeShiftHint(t)
  const cruiseSpd = t.cruiseControlSpeed > 0.5 ? speedValue(t.cruiseControlSpeed, mph) : null

  // Priority takeover widgets: reverse camera cue, speed camera warning, imminent maneuver
  const reverseActive = t.gear < 0
  const speedCamActive = Boolean(nav?.speedCameraDistance && nav.speedCameraDistance < 450)

  const renderCenter = () => {
    if (reverseActive) {
      return (
        <div className="cl-center-card cl-center-reverse">
          <div className="cl-center-tag">{zh ? '倒车档' : 'REVERSE'}</div>
          <div className="cl-center-big">R</div>
          <div className="cl-center-sub">{zh ? '请注意车尾盲区' : 'Check mirrors & rear'}</div>
        </div>
      )
    }
    if (speedCamActive && nav) {
      return (
        <div className="cl-center-card cl-center-alert">
          <div className="cl-center-tag">📷 {zh ? '测速拍照' : 'SPEED CAMERA'}</div>
          <div className="cl-center-big">{formatDistance(nav.speedCameraDistance ?? 0, mph)}</div>
          {nav.speedCameraLimit ? (
            <div className="cl-center-sub">
              {zh ? '限速' : 'Limit'} {speedValue(nav.speedCameraLimit, mph)} {speedUnit(mph)}
            </div>
          ) : null}
        </div>
      )
    }

    switch (settings.centerContent) {
      case 'speed':
        return (
          <div className="cl-center-card">
            <div className="cl-center-big">{spd}</div>
            <div className="cl-center-sub">{speedUnit(mph)}</div>
            {settings.showGear && (
              <div className="cl-center-pill">
                {gear.mode}
                {gear.number}
              </div>
            )}
          </div>
        )
      case 'gear':
        return (
          <div className="cl-center-card">
            <div className="cl-center-tag">{zh ? '当前档位' : 'GEAR'}</div>
            <div className="cl-center-big">
              {gear.mode}
              {gear.number}
            </div>
            <div className="cl-center-sub">{Math.round(t.engineRpm)} RPM</div>
          </div>
        )
      case 'map':
        return (
          <div className="cl-center-map-wrap">
            <ClusterMiniMap state={state} preview={preview} compact />
            {nav?.active && nav.distanceToTurn != null && (
              <div className="cl-center-map-badge">
                <span>{turnGlyph(nav.turn)}</span>
                <span>{formatDistance(nav.distanceToTurn, mph)}</span>
              </div>
            )}
          </div>
        )
      case 'music':
        return (
          <div className="cl-center-card">
            <div className="cl-center-tag">♪ {media?.source ?? (zh ? '媒体播放' : 'MEDIA')}</div>
            <div className="cl-center-title">{media?.title ?? (zh ? '未在播放' : 'Not Playing')}</div>
            <div className="cl-center-sub">{media?.artist ?? '—'}</div>
          </div>
        )
      case 'trip': {
        const avgCons = trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0) * 100
        return (
          <div className="cl-center-card">
            <div className="cl-center-tag">{zh ? '本次行程' : 'TRIP'}</div>
            <div className="cl-center-kv">
              <span>{zh ? '里程' : 'Dist'}</span>
              <strong>{mph ? `${(trip.distanceKm * 0.621371).toFixed(1)} mi` : `${trip.distanceKm.toFixed(1)} km`}</strong>
            </div>
            <div className="cl-center-kv">
              <span>{zh ? '油耗' : 'Avg'}</span>
              <strong>{avgCons.toFixed(1)} L/100</strong>
            </div>
            <div className="cl-center-kv">
              <span>{zh ? '用时' : 'Time'}</span>
              <strong>{formatDuration(trip.elapsedSeconds)}</strong>
            </div>
          </div>
        )
      }
      case 'job':
        return (
          <div className="cl-center-card">
            <div className="cl-center-tag">{zh ? '当前任务' : 'ACTIVE JOB'}</div>
            {job?.active ? (
              <>
                <div className="cl-center-title">{job.cargo}</div>
                <div className="cl-center-sub">→ {job.destinationCity}</div>
                <div className="cl-center-pill">{formatDistance(t.navigationDistance, mph)}</div>
              </>
            ) : (
              <div className="cl-center-sub">{zh ? '自由驾驶模式' : 'Free Roam'}</div>
            )}
          </div>
        )
      case 'navigation':
      default:
        return (
          <div className="cl-center-card">
            {nav?.active || t.navigationDistance > 50 ? (
              <>
                <div className="cl-nav-arrow" style={{ color: settings.accentColor }}>
                  {turnGlyph(nav?.turn ?? null)}
                </div>
                <div className="cl-center-title">
                  {nav?.distanceToTurn != null
                    ? formatDistance(nav.distanceToTurn, mph)
                    : formatDistance(t.navigationDistance, mph)}
                </div>
                <div className="cl-center-sub">{nav?.roadName ?? (zh ? '按导航行驶' : 'Follow Route')}</div>
                {t.navigationTime > 0 && (
                  <div className="cl-center-pill">
                    {formatDistance(t.navigationDistance, mph)} · {formatDuration(t.navigationTime)}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="cl-center-tag">{zh ? '巡航待命' : 'READY'}</div>
                <div className="cl-center-big">{spd}</div>
                <div className="cl-center-sub">{speedUnit(mph)}</div>
              </>
            )}
          </div>
        )
    }
  }

  // Right dial: EV Power/Regen kW mode vs Diesel RPM tachometer
  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)
  const dialSize = preview ? 196 : 398

  return (
    <div className="cl-dials-layout">
      <div className="cl-dial-col">
        <DialGauge
          value={spd}
          max={maxSpd}
          label={speedUnit(mph)}
          accent={settings.accentColor}
          style={settings.gaugeStyle}
          targetValue={cruiseSpd}
          badge={cruiseSpd ? `CC ${cruiseSpd}` : null}
          badgeColor="#22c55e"
          majorTicks={mph ? 9 : 7}
          size={dialSize}
        />
      </div>

      <div className="cl-center-col">
        {settings.showSpeedLimit && (
          <SpeedLimitSign
            limitMs={t.navigationSpeedLimit}
            nextLimitMs={nav?.nextSpeedLimit}
            mph={mph}
            isAts={isAts}
            currentSpeedMs={t.speed}
          />
        )}
        {renderCenter()}
      </div>

      <div className="cl-dial-col">
        {profile.electric ? (
          <DialGauge
            value={Math.max(0, evPower)}
            max={450}
            label="kW"
            sublabel={evPower < 0 ? (zh ? '能量回收' : 'REGEN') : zh ? '电驱输出' : 'POWER'}
            accent={settings.accentColor}
            style={settings.gaugeStyle}
            badge={settings.showGear ? `${gear.mode}${gear.number}` : null}
            majorTicks={6}
            size={dialSize}
            evMode
          />
        ) : (
          <DialGauge
            value={t.engineRpm}
            max={maxRpm}
            label="RPM"
            accent={settings.accentColor}
            style={settings.gaugeStyle}
            ecoBand={[0.4, 0.62]}
            redlineStart={0.8}
            badge={settings.showGear ? `${gear.mode}${gear.number}` : null}
            shiftHint={shiftHint}
            majorTicks={Math.max(5, Math.round(maxRpm / 500))}
            tickFormatter={(v) => (v / 1000).toFixed(1).replace(/\.0$/, '')}
            size={dialSize}
          />
        )}
      </div>
    </div>
  )
}
