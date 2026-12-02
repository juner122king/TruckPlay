import { ClusterManeuverGlyph, MusicNoteGlyph, SpeedCameraGlyph } from '../components/ClusterGlyphs'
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

const RPM_ECO_BAND: [number, number] = [0.4, 0.62]
const formatRpmTick = (v: number): string => (v / 1000).toFixed(1).replace(/\.0$/, '')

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

  const reverseActive = t.gear < 0
  const speedCamActive = Boolean(nav?.speedCameraDistance && nav.speedCameraDistance < 450)

  const renderCenter = () => {
    if (reverseActive) {
      return (
        <div className="cl-center-focus cl-center-alert-warn">
          <div className="cl-center-kicker">{zh ? '倒车档' : 'REVERSE'}</div>
          <div className="cl-center-hero">R</div>
          <div className="cl-center-sub">{zh ? '注意车尾与盲区' : 'Check mirrors & rear'}</div>
        </div>
      )
    }

    if (speedCamActive && nav) {
      return (
        <div className="cl-center-focus cl-center-alert-danger">
          <div className="cl-center-kicker cl-kicker-icon">
            <SpeedCameraGlyph className="cl-kicker-svg" />
            <span>{zh ? '测速拍照' : 'SPEED CAMERA'}</span>
          </div>
          <div className="cl-center-hero">{formatDistance(nav.speedCameraDistance ?? 0, mph)}</div>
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
          <div className="cl-center-focus">
            <div className="cl-center-hero">{spd}</div>
            <div className="cl-center-unit">{speedUnit(mph)}</div>
            {settings.showGear && (
              <div className="cl-center-chip">
                {gear.mode}
                {gear.number}
              </div>
            )}
          </div>
        )
      case 'gear':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-kicker">{zh ? '当前档位' : 'GEAR'}</div>
            <div className="cl-center-hero">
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
                <ClusterManeuverGlyph
                  turn={nav.turn}
                  roundaboutExit={nav.roundaboutExit}
                  className="cl-inline-maneuver"
                />
                <span>{formatDistance(nav.distanceToTurn, mph)}</span>
              </div>
            )}
          </div>
        )
      case 'music':
        return (
          <div className="cl-center-focus">
            <div className="cl-center-kicker cl-kicker-icon">
              <MusicNoteGlyph className="cl-kicker-svg" />
              <span>{media?.source ?? (zh ? '媒体播放' : 'MEDIA')}</span>
            </div>
            <div className="cl-center-title">{media?.title ?? (zh ? '未在播放' : 'Not Playing')}</div>
            <div className="cl-center-sub">{media?.artist ?? '—'}</div>
          </div>
        )
      case 'trip': {
        const avgCons =
          trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0) * 100
        return (
          <div className="cl-center-focus cl-center-ledger">
            <div className="cl-center-kicker">{zh ? '本次行程' : 'TRIP'}</div>
            <div className="cl-center-kv">
              <span>{zh ? '里程' : 'Dist'}</span>
              <strong>
                {mph ? `${(trip.distanceKm * 0.621371).toFixed(1)} mi` : `${trip.distanceKm.toFixed(1)} km`}
              </strong>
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
          <div className="cl-center-focus">
            <div className="cl-center-kicker">{zh ? '当前任务' : 'ACTIVE JOB'}</div>
            {job?.active ? (
              <>
                <div className="cl-center-title">{job.cargo}</div>
                <div className="cl-center-sub">{job.destinationCity}</div>
                <div className="cl-center-chip">{formatDistance(t.navigationDistance, mph)}</div>
              </>
            ) : (
              <div className="cl-center-sub">{zh ? '自由驾驶模式' : 'Free Roam'}</div>
            )}
          </div>
        )
      case 'navigation':
      default:
        return (
          <div className="cl-center-focus">
            {nav?.active || t.navigationDistance > 50 ? (
              <>
                <ClusterManeuverGlyph
                  turn={nav?.turn}
                  roundaboutExit={nav?.roundaboutExit}
                  className="cl-center-maneuver"
                />
                <div className="cl-center-nav-dist">
                  {nav?.distanceToTurn != null
                    ? formatDistance(nav.distanceToTurn, mph)
                    : formatDistance(t.navigationDistance, mph)}
                </div>
                <div className="cl-center-sub">{nav?.roadName ?? (zh ? '按导航行驶' : 'Follow Route')}</div>
                {t.navigationTime > 0 && (
                  <div className="cl-center-meta">
                    {formatDistance(t.navigationDistance, mph)} · {formatDuration(t.navigationTime)}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="cl-center-kicker">{zh ? '巡航待命' : 'READY'}</div>
                <div className="cl-center-hero">{spd}</div>
                <div className="cl-center-unit">{speedUnit(mph)}</div>
              </>
            )}
          </div>
        )
    }
  }

  const evPower = Math.round(((t.effectiveThrottle ?? 0) - (t.effectiveBrake ?? 0) * 0.65) * 420)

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
          badgeColor="#30D158"
          majorTicks={mph ? 9 : 7}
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
            evMode
          />
        ) : (
          <DialGauge
            value={Math.round(t.engineRpm)}
            max={maxRpm}
            label="RPM"
            accent={settings.accentColor}
            style={settings.gaugeStyle}
            ecoBand={RPM_ECO_BAND}
            redlineStart={0.8}
            badge={settings.showGear ? `${gear.mode}${gear.number}` : null}
            shiftHint={shiftHint}
            majorTicks={Math.max(5, Math.round(maxRpm / 500))}
            tickFormatter={formatRpmTick}
          />
        )}
      </div>
    </div>
  )
}
