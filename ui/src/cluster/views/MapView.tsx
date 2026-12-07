import { DriveRail } from '../components/DriveRail'
import { NavGuidance } from '../components/NavGuidance'
import type { ClusterState } from '../state/clusterStore'
import { ClusterMiniMap } from './ClusterMiniMap'

interface Props {
  state: ClusterState
  preview?: boolean
  topSlotOccupied?: boolean
}

export function MapView({ state, preview = false, topSlotOccupied = false }: Props) {
  return (
    <div className="cl-map-full">
      <ClusterMiniMap state={state} preview={preview} />
      <div className="cl-map-vignette" aria-hidden="true" />

      {/* Top floating turn-by-turn guidance capsule (yields to high-priority global alert pill) */}
      <NavGuidance state={state} variant="banner" avoidOverlap={topSlotOccupied} />

      {/* Left-anchored minimalist floating DriveRail (speed + gear + speed limit + ETA) */}
      <DriveRail state={state} variant="floating" showEta />
    </div>
  )
}
