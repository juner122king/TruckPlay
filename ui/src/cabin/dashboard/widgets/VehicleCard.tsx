import { useUsedTrucks } from '../../apps/freight/usedTrucks'
import { go } from '../../state/store'
import { useText } from '../../state/text'
import { useVehicleSummary } from '../vehicle'

/**
 * Dashboard Vehicle Status card:
 * At-a-glance fuel & range (with slim native `<progress>` bar), HOS rest countdown, and truck wear %,
 * highlighting urgent warnings (low fuel, air pressure, overheat, fatigue) and deep-linking into Freight.
 */
export function VehicleCard() {
  const text = useText()
  const summary = useVehicleSummary()
  if (!summary) return null

  const v = text.dashboard.vehicle
  const handleOpen = () => {
    useUsedTrucks.getState().setPendingNavigation(summary.preferredTab)
    go({ type: 'openApp', app: 'freight' })
  }

  return (
    <article
      className={`widget glass dash-card vehicle severity-${summary.severity}`}
      aria-label={`${v.title}: ${summary.warningLabel ?? v.statusOk}`}
    >
      <button type="button" className="dash-card-btn" onClick={handleOpen}>
        <div className="dash-card-head">
          <span className="dash-card-title">{v.title}</span>
          <span className={`vehicle-status-pill severity-${summary.severity}`}>
            {summary.warningLabel ?? v.statusOk}
          </span>
        </div>

        <div className="vehicle-metrics">
          <div className={`vehicle-metric severity-${summary.fuelSeverity}`}>
            <span className="vehicle-metric-label">{v.fuel}</span>
            <span className="vehicle-metric-value">{summary.fuelRangeText}</span>
            {summary.fuelPercent !== null && (
              <progress
                className={`vehicle-fuel-bar severity-${summary.fuelSeverity}`}
                max={100}
                value={summary.fuelPercent}
                aria-label={`${v.fuel} ${summary.fuelPercent}%`}
              />
            )}
          </div>

          <div className={`vehicle-metric severity-${summary.hosSeverity}`}>
            <span className="vehicle-metric-label">{v.hos}</span>
            <span className="vehicle-metric-value">{summary.hosText}</span>
          </div>

          <div className={`vehicle-metric severity-${summary.wearSeverity}`}>
            <span className="vehicle-metric-label">{v.wear}</span>
            <span className="vehicle-metric-value">{summary.wearPercent}%</span>
          </div>
        </div>
      </button>
    </article>
  )
}
