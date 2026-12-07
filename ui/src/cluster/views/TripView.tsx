import { DriveRail } from '../components/DriveRail'
import {
  type ClusterState,
  formatDuration,
  formatFuelConsumption,
  formatFuelVolume,
  isZhLang,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

export function TripView({ state }: Props) {
  const { telemetry: t, trip, profile, mph, language } = state
  const zh = isZhLang(language)

  const distNum = mph ? (trip.distanceKm * 0.621371).toFixed(1) : trip.distanceKm.toFixed(1)
  const distUnit = mph ? 'mi' : 'km'
  const avgSpdKmh = trip.elapsedSeconds > 10 ? (trip.distanceKm / trip.elapsedSeconds) * 3600 : Math.abs(t.speed) * 3.6
  const avgSpdNum = mph ? Math.round(avgSpdKmh * 0.621371) : Math.round(avgSpdKmh)
  const avgSpdUnit = mph ? 'mph' : 'km/h'
  const avgSpdVal = `${avgSpdNum} ${avgSpdUnit}`
  const maxSpdVal = mph ? `${Math.round(trip.maxSpeedKmh * 0.621371)} mph` : `${Math.round(trip.maxSpeedKmh)} km/h`
  const avgFuelL100 =
    trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0.3) * 100
  const fuelConsFmt = formatFuelConsumption(avgFuelL100, mph)
  const fuelVolFmt = formatFuelVolume(trip.fuelUsedL, mph)
  const socPct =
    t.fuelCapacity && t.fuelCapacity > 0 ? Math.max(0, Math.min(100, Math.round((t.fuel / t.fuelCapacity) * 100))) : 0
  const rangeNum = mph ? Math.round(t.fuelRange * 0.621371) : Math.round(t.fuelRange)
  const restMin = t.nextRestStop ?? 0
  const restDisplay = restMin > 0 ? formatDuration(restMin * 60) : zh ? '状态良好' : 'Rested'

  const secondary = [
    { label: zh ? '驾驶时长' : 'Driving Time', value: formatDuration(trip.elapsedSeconds) },
    { label: zh ? '平均车速' : 'Average Speed', value: avgSpdVal },
    { label: zh ? '最高车速' : 'Peak Speed', value: maxSpdVal },
    profile.electric
      ? { label: zh ? '剩余电量' : 'Battery SoC', value: `${socPct}%` }
      : { label: zh ? '已耗燃油' : 'Fuel Used', value: `${fuelVolFmt.value} ${fuelVolFmt.unit}` },
    { label: zh ? '距离休息' : 'Next Rest', value: restDisplay, accent: restMin > 0 && restMin < 90 },
  ]

  return (
    <div className="cl-rail-layout">
      <DriveRail state={state} />

      <div className="cl-v-divider" aria-hidden="true" />

      <div className="cl-rail-content">
        <header className="cl-rail-head">
          <div className="cl-section-kicker">{zh ? '行车电脑统计' : 'TRIP COMPUTER'}</div>
          <div className="cl-section-title">{zh ? '本次行程数据' : 'Current Journey'}</div>
        </header>

        <div className="cl-trip-body">
          {/* Primary hero strip (3 editorial focal metrics) */}
          <div className="cl-trip-heroes">
            <div className="cl-trip-hero">
              <span className="cl-trip-label">{zh ? '本次行驶里程' : 'Trip Distance'}</span>
              <div className="cl-trip-hero-val">
                <strong>{distNum}</strong>
                <span>{distUnit}</span>
              </div>
            </div>

            {profile.electric ? (
              <div className="cl-trip-hero">
                <span className="cl-trip-label">{zh ? '平均行驶车速' : 'Average Speed'}</span>
                <div className="cl-trip-hero-val">
                  <strong>{avgSpdNum}</strong>
                  <span>{avgSpdUnit}</span>
                </div>
              </div>
            ) : (
              <div className="cl-trip-hero">
                <span className="cl-trip-label">{zh ? '平均能耗' : 'Avg Consumption'}</span>
                <div className="cl-trip-hero-val">
                  <strong>{fuelConsFmt.value}</strong>
                  <span>{fuelConsFmt.unit}</span>
                </div>
              </div>
            )}

            <div className="cl-trip-hero">
              <span className="cl-trip-label">{zh ? '预计剩余续航' : 'Estimated Range'}</span>
              <div className="cl-trip-hero-val">
                <strong>{rangeNum}</strong>
                <span>{distUnit}</span>
              </div>
            </div>
          </div>

          {/* Secondary ledger strip */}
          <div className="cl-trip-ledger">
            {secondary.map((item) => (
              <div key={item.label} className="cl-ledger-item">
                <span className="cl-trip-label">{item.label}</span>
                <strong className={`cl-ledger-val ${item.accent ? 'cl-text-warn' : ''}`}>{item.value}</strong>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
