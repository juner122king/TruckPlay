import type { TruckInfo } from '../../shared/host'
import { brandTitle } from '../state/clusterStore'

interface Props {
  truck: TruckInfo | null
  accent: string
  elapsedMs: number
  showStartup: boolean
}

const STARTUP_DURATION_MS = 2800

export function StartupOverlay({ truck, accent, elapsedMs, showStartup }: Props) {
  if (!showStartup || elapsedMs < 0 || elapsedMs > STARTUP_DURATION_MS) return null
  const fading = elapsedMs > STARTUP_DURATION_MS - 600
  const title = brandTitle(truck)
  const isCursive = title === 'hello'

  return (
    <div className={`cl-startup ${fading ? 'cl-startup-fade' : ''}`}>
      <div className="cl-startup-glow" style={{ background: `radial-gradient(circle, ${accent}55, transparent 70%)` }} />
      <div className={`cl-startup-title ${isCursive ? 'cl-startup-cursive' : ''}`}>{title}</div>
      {truck?.name && <div className="cl-startup-sub">{truck.name}</div>}
      <div className="cl-startup-line" style={{ background: `linear-gradient(90deg, transparent, ${accent}, transparent)` }} />
    </div>
  )
}
