import { useEffect, useState } from 'react'
import { useLive } from '../state/store'
import { useText } from '../state/text'
import { followZoom } from './liveMap'
import { computeScaleBar, type ScaleBarReading } from './scaleBar'

export function MapScaleBarView({ reading, ariaLabel }: { reading: ScaleBarReading; ariaLabel: string }) {
  return (
    <div className="map-scale-bar" role="status" aria-label={ariaLabel}>
      <span className="map-scale-label">{reading.label}</span>
      <span className="map-scale-bracket" style={{ width: `${reading.widthPx}px` }} aria-hidden="true" />
    </div>
  )
}

/** Live bottom-right map scale indicator synced to MapLibre zoom buckets and profile metric/imperial units. */
export function MapScaleBar() {
  const mph = useLive((state) => state.mph)
  const text = useText()
  const [zoom, setZoom] = useState(15)

  useEffect(() => followZoom(setZoom), [])

  const reading = computeScaleBar(zoom, mph)
  return <MapScaleBarView reading={reading} ariaLabel={text.nav.scaleLabel(reading.label)} />
}
