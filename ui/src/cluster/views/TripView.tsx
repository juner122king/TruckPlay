import {
  type ClusterState,
  formatDuration,
  formatGearLabel,
  isZhLang,
  speedUnit,
  speedValue,
} from '../state/clusterStore'

interface Props {
  state: ClusterState
}

export function TripView({ state }: Props) {
  const { telemetry: t, trip, settings, mph, language } = state
  const zh = isZhLang(language)
  const spd = speedValue(t.speed, mph)
  const gear = formatGearLabel(t)

  const distDisplay = mph
    ? `${(trip.distanceKm * 0.621371).toFixed(1)} mi`
    : `${trip.distanceKm.toFixed(1)} km`
  const avgSpdKmh = trip.elapsedSeconds > 10 ? (trip.distanceKm / trip.elapsedSeconds) * 3600 : Math.abs(t.speed) * 3.6
  const avgSpdDisplay = mph ? `${Math.round(avgSpdKmh * 0.621371)} mph` : `${Math.round(avgSpdKmh)} km/h`
  const maxSpdDisplay = mph ? `${Math.round(trip.maxSpeedKmh * 0.621371)} mph` : `${Math.round(trip.maxSpeedKmh)} km/h`
  const avgFuelL100 =
    trip.distanceKm > 0.5 ? (trip.fuelUsedL / trip.distanceKm) * 100 : (t.fuelAvgConsumption ?? 0.3) * 100
  const rangeDisplay = mph ? `${Math.round(t.fuelRange * 0.621371)} mi` : `${Math.round(t.fuelRange)} km`
  const restMin = t.nextRestStop ?? 0
  const restDisplay = restMin > 0 ? formatDuration(restMin * 60) : zh ? '无需休息' : 'Rested'

  const cards = [
    { label: zh ? '本次里程' : 'Trip Distance', value: distDisplay },
    { label: zh ? '驾驶时长' : 'Driving Time', value: formatDuration(trip.elapsedSeconds) },
    { label: zh ? '平均车速' : 'Average Speed', value: avgSpdDisplay },
    { label: zh ? '最高车速' : 'Peak Speed', value: maxSpdDisplay },
    { label: zh ? '平均油耗' : 'Avg Consumption', value: `${avgFuelL100.toFixed(1)} L/100km` },
    { label: zh ? '已耗燃油' : 'Fuel Used', value: `${trip.fuelUsedL.toFixed(1)} L` },
    { label: zh ? '剩余续航' : 'Est. Range', value: rangeDisplay },
    { label: zh ? '距离休息' : 'Next Rest', value: restDisplay },
  ]

  return (
    <div className="cl-service-layout">
      <div className="cl-service-head">
        <div>
          <div className="cl-section-kicker">{zh ? '行车电脑统计' : 'TRIP COMPUTER'}</div>
          <div className="cl-section-title">{zh ? '本次行程数据' : 'Current Journey'}</div>
        </div>
        <div className="cl-compact-speed">
          <strong>{spd}</strong>
          <span>{speedUnit(mph)}</span>
          {settings.showGear && (
            <span className="cl-center-pill">
              {gear.mode}
              {gear.number}
            </span>
          )}
        </div>
      </div>

      <div className="cl-trip-grid">
        {cards.map((c) => (
          <div key={c.label} className="cl-trip-card">
            <span className="cl-trip-label">{c.label}</span>
            <strong className="cl-trip-value">{c.value}</strong>
          </div>
        ))}
      </div>
    </div>
  )
}
