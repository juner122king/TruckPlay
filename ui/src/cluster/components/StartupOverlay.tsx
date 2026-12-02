import { memo } from 'react'
import type { TruckInfo } from '../../shared/host'
import { brandTitle } from '../state/clusterStore'

interface Props {
  truck: TruckInfo | null
  accent: string
  active?: boolean
  fading?: boolean
  elapsedMs?: number
  showStartup: boolean
}

const STARTUP_DURATION_MS = 2800

export const StartupOverlay = memo(function StartupOverlay({
  truck,
  accent,
  active,
  fading,
  elapsedMs = -1,
  showStartup,
}: Props) {
  const isActive = active !== undefined ? active : elapsedMs >= 0 && elapsedMs <= STARTUP_DURATION_MS
  if (!showStartup || !isActive) return null
  const isFading = fading !== undefined ? fading : elapsedMs > STARTUP_DURATION_MS - 600
  const title = brandTitle(truck)
  const isCursive = title === 'hello'

  return (
    <div className={`cl-startup ${isFading ? 'cl-startup-fade' : ''}`}>
      <div className={`cl-startup-title ${isCursive ? 'cl-startup-cursive' : ''}`}>{title}</div>
      {truck?.name && <div className="cl-startup-sub">{truck.name}</div>}
      <div
        className="cl-startup-line"
        style={{
          background: `linear-gradient(90deg, transparent, color-mix(in oklab, ${accent} 78%, white), transparent)`,
        }}
      />
    </div>
  )
})
