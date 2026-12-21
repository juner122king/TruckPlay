import { memo, useEffect, useState } from 'react'
import type { GlobalClusterAlert } from '../state/clusterStore'
import { SpeedCameraGlyph, StatusKindGlyph } from './ClusterGlyphs'

interface Props {
  alert: GlobalClusterAlert | null
  lite?: boolean
}

const EXIT_DURATION_MS = 160

function sameAlert(a: GlobalClusterAlert | null, b: GlobalClusterAlert | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.key === b.key &&
    a.kind === b.kind &&
    a.tier === b.tier &&
    a.source === b.source &&
    a.title === b.title &&
    a.subtitle === b.subtitle
  )
}

export const ClusterNotification = memo(function ClusterNotification({ alert, lite = false }: Props) {
  const [prevAlert, setPrevAlert] = useState<GlobalClusterAlert | null>(alert)
  const [cached, setCached] = useState<GlobalClusterAlert | null>(alert)

  if (!sameAlert(alert, prevAlert)) {
    setPrevAlert(alert)
    if (alert) {
      setCached(alert)
    } else if (lite) {
      setCached(null)
    }
  }

  useEffect(() => {
    if (alert || !cached || lite) return
    const timer = window.setTimeout(() => setCached(null), EXIT_DURATION_MS)
    return () => window.clearTimeout(timer)
  }, [alert, cached, lite])

  const shown = alert ?? cached
  if (!shown) return null
  const leaving = !alert && Boolean(cached)

  return (
    <div
      key={shown.key}
      className={`cl-notif cl-notif-${shown.kind} cl-notif-tier${shown.tier} ${leaving ? 'cl-notif-leaving' : ''}`}
      role="status"
      aria-live={shown.tier === 3 ? 'assertive' : 'polite'}
    >
      {shown.source === 'speedCamera' ? (
        <SpeedCameraGlyph className="cl-notif-icon" />
      ) : (
        <StatusKindGlyph kind={shown.kind} className="cl-notif-icon" />
      )}
      <div className="cl-notif-text">
        <span className="cl-notif-title">{shown.title}</span>
        {shown.subtitle && <span className="cl-notif-sub">{shown.subtitle}</span>}
      </div>
    </div>
  )
})
