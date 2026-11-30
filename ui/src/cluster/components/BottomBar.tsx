import type { ClusterDesign } from '../../shared/host'
import { type ClusterState, formatClock, isZhLang, speedUnit, speedValue } from '../state/clusterStore'

interface Props {
  state: ClusterState
}

const DESIGN_LABELS_ZH: Record<ClusterDesign, string> = {
  dials: '双表盘',
  bars: '条形仪表',
  music: '音乐',
  map: '全屏地图',
  mapDials: '地图+表盘',
  service: '车况诊断',
  trip: '行车电脑',
  job: '任务详情',
  assist: '驾驶辅助',
}

const DESIGN_LABELS_EN: Record<ClusterDesign, string> = {
  dials: 'Dials',
  bars: 'Bars',
  music: 'Music',
  map: 'Map',
  mapDials: 'Map + Dials',
  service: 'Service',
  trip: 'Trip',
  job: 'Job',
  assist: 'Assist',
}

export function BottomBar({ state }: Props) {
  const { telemetry: t, settings, weather, mph, language, profile } = state
  const zh = isZhLang(language)
  const fuelPct =
    t.fuelCapacity && t.fuelCapacity > 0
      ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100)))
      : Math.max(0, Math.min(100, Math.round(t.fuelRange / 20)))
  const rangeVal = mph ? `${Math.round(t.fuelRange * 0.621371)} mi` : `${Math.round(t.fuelRange)} km`
  const odoVal = t.odometer
    ? mph
      ? `${Math.round(t.odometer * 0.621371).toLocaleString()} mi`
      : `${Math.round(t.odometer).toLocaleString()} km`
    : '—'
  const clock = formatClock(t.gameTime, t.multiplayerTimeOffset)
  const cruise = t.cruiseControlSpeed > 0.5 ? `${speedValue(t.cruiseControlSpeed, mph)} ${speedUnit(mph)}` : null
  const viewLabel = zh ? DESIGN_LABELS_ZH[settings.activeDesign] : DESIGN_LABELS_EN[settings.activeDesign]
  const airBar = t.brakeAirPressure ? (t.brakeAirPressure * 0.0689476).toFixed(1) : null
  const waterC = t.waterTemperature ? `${Math.round(t.waterTemperature)}°C` : null

  if (settings.barStyle === 'minimal') {
    return (
      <div className="cl-bottom-bar cl-bottom-minimal">
        <span className="cl-bar-item">
          {profile.electric ? '⚡' : '⛽'} {fuelPct}% · {rangeVal}
        </span>
        {cruise && <span className="cl-bar-pill cl-bar-cruise">CC {cruise}</span>}
        <span className="cl-bar-item">{clock}</span>
        <span className="cl-bar-pill">{viewLabel}</span>
      </div>
    )
  }

  return (
    <div className="cl-bottom-bar">
      <div className="cl-bar-group">
        <div className="cl-bar-fuel">
          <span className="cl-bar-icon">{profile.electric ? '⚡' : '⛽'}</span>
          <div className="cl-bar-meter">
            <div
              className="cl-bar-meter-fill"
              style={{
                width: `${fuelPct}%`,
                background: fuelPct < 15 ? '#f59e0b' : profile.electric ? '#22c55e' : settings.accentColor,
              }}
            />
          </div>
          <span className="cl-bar-strong">{fuelPct}%</span>
          <span className="cl-bar-muted">{rangeVal}</span>
        </div>
        {airBar && (
          <span className="cl-bar-item">
            <span className="cl-bar-muted">AIR</span> {airBar} bar
          </span>
        )}
        {waterC && (
          <span className="cl-bar-item">
            <span className="cl-bar-muted">TEMP</span> {waterC}
          </span>
        )}
      </div>

      <div className="cl-bar-group">
        {cruise && <span className="cl-bar-pill cl-bar-cruise">CC {cruise}</span>}
        <span className="cl-bar-item">{weather?.now === 'rain' ? '🌧' : t.lowBeam ? '🌙' : '☀'}</span>
        <span className="cl-bar-strong">{clock}</span>
        <span className="cl-bar-muted">ODO {odoVal}</span>
        <span className="cl-bar-pill">{viewLabel}</span>
      </div>
    </div>
  )
}
