import { useUsedTrucks } from '../../apps/freight/usedTrucks'
import { go, useLive } from '../../state/store'
import { EMPTY, useDestinationView } from '../widgetState'

/**
 * Dashboard Destination / Freight Waybill card:
 * Displays active job pickup/delivery (or free-route destination) with Liquid Glass typography,
 * late-delivery emphasis, and one-tap deep link to Freight Waybill (when hauling) or Maps.
 */
export function DestinationCard() {
  const view = useDestinationView()
  const hasJob = useLive((state) => state.job !== null)

  if (view === EMPTY) return null

  const handleOpen = () => {
    if (hasJob) {
      useUsedTrucks.getState().setPendingNavigation('dispatch')
      go({ type: 'openApp', app: 'freight' })
    } else {
      go({ type: 'openApp', app: 'maps' })
    }
  }

  return (
    <article
      className={`widget glass dash-card job${view.late ? ' is-late' : ''}`}
      aria-label={`${view.kicker}: ${view.title}`}
    >
      <button type="button" className="dash-card-btn" onClick={handleOpen}>
        <div className="dash-card-head">
          <span className={`dash-kicker-pill${view.late ? ' danger' : hasJob ? ' accent' : ''}`}>{view.kicker}</span>
          <span className="dash-card-chevron" aria-hidden="true">
            <svg viewBox="0 0 16 16">
              <path d="m6 3.5 4.5 4.5L6 12.5" />
            </svg>
          </span>
        </div>
        <div className="job-body">
          <div className="destination">{view.title}</div>
          {view.subtitle && <div className="place">{view.subtitle}</div>}
          <div className={`deadline${view.late ? ' late' : ''}`}>{view.detail}</div>
        </div>
      </button>
    </article>
  )
}
