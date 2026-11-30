import { pixelsPerMetre } from './projection'

export interface ScaleBarReading {
  /** Human-readable scale label, e.g. `200m`, `1km`, `500 ft`, `0.5 mi`. */
  label: string
  /** Rendered CSS pixel width of the scale bar bracket. */
  widthPx: number
}

interface ScaleStep {
  metres: number
  label: string
}

const FOOT = 0.3048
const MILE = 1609.344

const METRIC_STEPS: readonly ScaleStep[] = [
  { metres: 10, label: '10m' },
  { metres: 20, label: '20m' },
  { metres: 50, label: '50m' },
  { metres: 100, label: '100m' },
  { metres: 200, label: '200m' },
  { metres: 500, label: '500m' },
  { metres: 1000, label: '1km' },
  { metres: 2000, label: '2km' },
  { metres: 5000, label: '5km' },
  { metres: 10_000, label: '10km' },
  { metres: 20_000, label: '20km' },
  { metres: 50_000, label: '50km' },
  { metres: 100_000, label: '100km' },
]

const IMPERIAL_STEPS: readonly ScaleStep[] = [
  { metres: 50 * FOOT, label: '50 ft' },
  { metres: 100 * FOOT, label: '100 ft' },
  { metres: 200 * FOOT, label: '200 ft' },
  { metres: 500 * FOOT, label: '500 ft' },
  { metres: 1000 * FOOT, label: '1000 ft' },
  { metres: 0.2 * MILE, label: '0.2 mi' },
  { metres: 0.5 * MILE, label: '0.5 mi' },
  { metres: 1 * MILE, label: '1 mi' },
  { metres: 2 * MILE, label: '2 mi' },
  { metres: 5 * MILE, label: '5 mi' },
  { metres: 10 * MILE, label: '10 mi' },
  { metres: 20 * MILE, label: '20 mi' },
  { metres: 50 * MILE, label: '50 mi' },
]

/**
 * Selects a crisp round distance step for the current MapLibre zoom level whose on-screen length
 * fits neatly inside `maxWidthPx` (default 104 CSS px).
 */
export function computeScaleBar(zoom: number, mph: boolean, maxWidthPx = 104): ScaleBarReading {
  const safeZoom = Number.isFinite(zoom) ? zoom : 15
  const pxPerMetre = pixelsPerMetre(safeZoom)
  const steps = mph ? IMPERIAL_STEPS : METRIC_STEPS

  let chosen = steps[0]
  for (const step of steps) {
    if (step.metres * pxPerMetre <= maxWidthPx) {
      chosen = step
    } else {
      break
    }
  }
  const rawWidth = chosen.metres * pxPerMetre
  const widthPx = Math.round(Math.max(42, Math.min(maxWidthPx, rawWidth)))
  return { label: chosen.label, widthPx }
}
